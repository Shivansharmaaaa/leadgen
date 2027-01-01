// The Chrome half of the Leadgen browser agent. Commands arrive from the native
// host; pages are driven through chrome.debugger (the DevTools protocol).
//
// Three rules are enforced here, because only here are they free of races:
//   - it touches only tabs it opened, or that those tabs opened;
//   - every command names the approved sites, checked against the page that is
//     really loaded just before acting, and for an embedded frame against the
//     frame's own site and every page around it;
//   - what is clicked, typed in or chosen from is still what the user approved.

const HOST = "com.leadgen.browser";
const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "tab",
  "menuitem", "menuitemcheckbox", "menuitemradio", "listbox", "option", "slider", "spinbutton", "treeitem",
]);
/** Chrome's own names for date, time and colour fields. Inside each is a spinbutton per part, which typing cannot fill. */
const PICKERS = new Set(["Date", "DateTime", "InputTime", "ColorWell"]);
const PAGE_CHARS = 8000;
/** Words that mark a field only the user may fill. Tested on spaced-out, accent-free lower case. */
const SECRET = new RegExp([
  "passwor[dt]", "passwd", "pass ?(code|phrase)", "contrasena", "mot de passe", "kennwort", "wachtwoord",
  "\\b(pwd|senha|parola|pin|t?otp|2fa|mfa|ssn|iban|cvc2?|cvv2?|csc)\\b",
  "one ?time ?(code|pass)", "(verification|security|authentication|authenticator|login|sms) ?code", "code de verification",
  "(card|\\bcc) ?(number|num\\b|no\\b|holder|name|exp|month|year|cvc|cvv|csc|code|type)", "name on (the )?card",
  "\\bexp(iry|iration)?\\b( ?(date|month|year))?$", "\\bexp(iry|iration) ?(date|month|year)",
  "tarjeta", "kreditkarte", "kartennummer", "carte (bancaire|de credit)", "numero de carte", "carta di credito",
  "social security", "bank account", "routing number", "sort code",
].join("|"));

/** tabId -> what is known about the tab. Present only while the debugger is attached. */
const attached = new Map();
/** Element numbers are never reused, so an old one can only be refused, not hit something else. */
let nextRef = 1;
let port = null;
let stoppedByUser = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** `session` is a frame that runs in its own process; empty for the page itself. */
const cdp = (tabId, method, params = {}, session = "") =>
  chrome.debugger.sendCommand(session ? { tabId, sessionId: session } : { tabId }, method, params);
const fault = (message, more) => Object.assign(new Error(message), more);

// ─── Connection ─────────────────────────────────────────────────────────────

function connect() {
  if (port) return;
  // An open native port also keeps this service worker alive.
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => {
    // Reading lastError stops Chrome logging it: a host that isn't installed yet is normal.
    void chrome.runtime.lastError;
    port = null;
    void release();
  });
}
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.alarms.onAlarm.addListener(connect);
chrome.alarms.create("connect", { periodInMinutes: 0.5 });
connect();

/** DevTools errors arrive as JSON text. */
function plain(message) {
  try { return JSON.parse(message).message ?? message; } catch { return message; }
}

async function onMessage({ id, action, params }) {
  if (action === "release") return release();
  const from = port;
  let reply;
  try {
    if (stoppedByUser) throw new Error("stopped");
    if (!Object.hasOwn(ACTIONS, action)) throw new Error(`Unknown action ${action}`);
    reply = { id, result: await ACTIONS[action](params) };
  } catch (err) {
    reply = { id, error: plain(err.message), needsSite: err.needsSite, embeddedIn: err.embeddedIn, code: err.code };
  }
  if (stoppedByUser) reply = { id, error: "The user stopped the browser agent from Chrome.", code: "stopped" };
  if (port === from) port?.postMessage(reply);
}

/** The agent has gone: let go of the pages, and leave the tabs for the user. */
async function release() {
  stoppedByUser = false;
  const ids = [...attached.keys()];
  attached.clear();
  born.clear();
  await Promise.allSettled(ids.map((tabId) => chrome.debugger.detach({ tabId })));
}

// ─── Tabs ───────────────────────────────────────────────────────────────────

async function owned() {
  const { tabIds = [] } = await chrome.storage.session.get("tabIds");
  const live = await Promise.all(tabIds.map((id) => chrome.tabs.get(id).catch(() => null)));
  return live.filter(Boolean);
}

/** One at a time: two tabs opening together would overwrite each other's entry. */
let owning = Promise.resolve();
function own(tab) {
  owning = owning.catch(() => {}).then(async () => {
    const mine = await owned();
    await chrome.storage.session.set({ tabIds: [...mine.map((t) => t.id), tab.id] });
    try {
      const sibling = mine.find((t) => t.windowId === tab.windowId && t.groupId !== -1);
      const groupId = await chrome.tabs.group(sibling
        ? { tabIds: tab.id, groupId: sibling.groupId }
        : { tabIds: tab.id, createProperties: { windowId: tab.windowId } });
      await chrome.tabGroups.update(groupId, { title: "Leadgen", color: "blue" });
    } catch { /* a pop-up window has no tab groups; the tab is still ours */ }
  });
  return owning;
}

chrome.tabs.onCreated.addListener((tab) => {
  const opener = tab.openerTabId && attached.get(tab.openerTabId);
  if (!opener) return;
  opener.opened.push(tab.id);
  born.add(tab.id);
  return own(tab);
});

async function attach(tabId) {
  if (!(await owned()).some((t) => t.id === tabId)) {
    throw fault("That tab is closed, or does not belong to the agent.", { code: "noTab" });
  }
  if (attached.has(tabId)) return attached.get(tabId);
  await chrome.debugger.attach({ tabId }, "1.3");
  const state = {
    refs: new Map(),      // number -> { frameId, loaderId, node }
    frameIds: [],         // frame number - 1 -> Chrome's frame id
    sessions: new Set(),  // frames that run in their own process
    starting: [],         // ...and are still being set up
    requests: new Map(),  // background requests under way -> when they started
    dialogs: [], opened: [],
  };
  attached.set(tabId, state);
  try {
    await start(tabId);
    // Lets focus work while the user is busy in another window.
    await cdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true });
    // A page must not be able to hang on a file picker. Older Chromes lack this.
    await cdp(tabId, "Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => {});
  } catch (err) {
    attached.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
    throw err;
  }
  return state;
}

/** Switch on what is needed in a page, or in a frame with its own process. */
async function start(tabId, session = "") {
  await cdp(tabId, "Page.enable", {}, session);
  await cdp(tabId, "DOM.enable", {}, session);
  await cdp(tabId, "Accessibility.enable", {}, session);
  await cdp(tabId, "Network.enable", {}, session).catch(() => {});
  // Without this, frames from other sites stay invisible. The page itself still works.
  await cdp(tabId, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session).catch(() => {});
}

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  attached.delete(tabId);
  // "Cancel" on Chrome's debugging bar is the user's stop button.
  if (reason === "canceled_by_user") stoppedByUser = true;
});

chrome.debugger.onEvent.addListener(({ tabId, sessionId = "" }, method, params) => {
  const state = attached.get(tabId);
  if (!state) return;
  switch (method) {
    case "Page.javascriptDialogOpening":
      // An open dialog freezes the page. Dismissing is the answer that does nothing.
      state.dialogs.push(`${params.type}: ${params.message}`.slice(0, 300));
      cdp(tabId, "Page.handleJavaScriptDialog", { accept: params.type === "alert" }, sessionId).catch(() => {});
      break;
    case "Page.fileChooserOpened": state.dialogs.push("file picker: not opened"); break;
    case "Page.downloadWillBegin":
      state.dialogs.push(`download: ${params.suggestedFilename}`.slice(0, 300));
      expectDownload(params.url);
      break;
    case "Page.frameNavigated": if (!sessionId && !params.frame.parentId) state.requests.clear(); break;
    case "Network.requestWillBeSent":
      if (params.type === "XHR" || params.type === "Fetch") state.requests.set(params.requestId, Date.now());
      break;
    case "Network.loadingFinished":
    case "Network.loadingFailed": state.requests.delete(params.requestId); break;
    case "Target.attachedToTarget":
      if (params.targetInfo.type !== "iframe") break;
      state.sessions.add(params.sessionId);
      state.starting.push(start(tabId, params.sessionId).catch(() => state.sessions.delete(params.sessionId)));
      break;
    case "Target.detachedFromTarget": state.sessions.delete(params.sessionId); break;
  }
});

// ─── Downloads ──────────────────────────────────────────────────────────────

// Chrome does not let an extension forbid a tab's downloads, and does not say which
// tab a download is from. So: match it by address with what the agent's tabs reported,
// whichever comes first, and remove it. The user's own downloads are left alone.
const DOWNLOAD_MATCH_MS = 5000;
/** Addresses the agent's tabs began to download, and downloads Chrome began, of the last seconds. */
let expected = [];
let begun = [];
/** Tabs opened by the agent's tabs in this run. */
const born = new Set();

function expectDownload(url) {
  expected.push({ url, at: Date.now() });
  matchDownloads();
}
chrome.downloads.onCreated.addListener(async ({ id, url, finalUrl }) => {
  begun.push({ id, urls: [url, finalUrl], at: Date.now() });
  matchDownloads();
  // A new tab that turns out to be a file is not attached, so it reports nothing itself. Chrome
  // closes it at once: ask now, and listen too, because it shows its address in its last update.
  for (const tabId of born) void chrome.tabs.get(tabId).then((t) => t.pendingUrl && expectDownload(t.pendingUrl), () => {});
});
chrome.tabs.onUpdated.addListener((tabId, _, { pendingUrl }) => {
  if (pendingUrl && born.has(tabId)) expectDownload(pendingUrl);
});

function matchDownloads() {
  const recent = (e) => Date.now() - e.at < DOWNLOAD_MATCH_MS;
  expected = expected.filter(recent);
  begun = begun.filter((d) => {
    if (!recent(d)) return false;
    if (!expected.some((e) => d.urls.includes(e.url))) return true;
    void discard(d.id);
    return false;
  });
}

let lastDiscard = 0;
async function discard(id) {
  lastDiscard = Date.now();
  await chrome.downloads.cancel(id).catch(() => {});
  // A small file is complete before it can be cancelled.
  const [item] = await chrome.downloads.search({ id });
  if (item?.state === "complete") await chrome.downloads.removeFile(id).catch(() => {});
}

// ─── Sites and frames ───────────────────────────────────────────────────────

/** Kept the same as siteOf in src/server/browser/agent.ts. */
function siteOf(url) {
  const u = URL.parse(url);
  return u && /^https?:$/.test(u.protocol) ? u.host.replace(/^www\./, "") : null;
}

function requireSite(url, sites) {
  const site = siteOf(url);
  if (!site) throw new Error("No web page is loaded in this tab, or it failed to load. Navigate to a full http(s) address.");
  if (!sites.includes(site)) throw fault(`${site} is not approved`, { needsSite: site });
}

/** Every frame in the tab by id. A frame with its own process is reached through its own session. */
async function framesOf(tabId) {
  const state = attached.get(tabId);
  const frames = new Map();
  for (const session of ["", ...(state?.sessions ?? [])]) {
    let tree;
    try {
      ({ frameTree: tree } = await cdp(tabId, "Page.getFrameTree", {}, session));
    } catch (err) {
      if (!session) throw err;
      continue; // that frame has just gone
    }
    const walk = ({ frame, childFrames = [] }) => {
      const main = !session && frame === tree.frame;
      frames.set(frame.id, {
        id: frame.id, loaderId: frame.loaderId, url: frame.url + (frame.urlFragment ?? ""), session, root: tree.frame.id, main, parentId: frame.parentId,
        site: siteOf(frame.url),
      });
      for (const child of childFrames) walk(child);
    };
    walk(tree);
  }
  for (const f of frames.values()) {
    // A frame written by its page (about:blank, srcdoc) has that page's origin, unless it is sandboxed.
    // Only the document knows: the frame tree's own securityOrigin is made from the address.
    if (!f.site && !f.main) f.site = siteOf(await inFrame(tabId, f, () => self.origin).catch(() => "") ?? "");
  }
  return frames;
}

const mainOf = (frames) => [...frames.values()].find((f) => f.main);

/** The frame and everything around it, outermost first. Null if that is not known for certain. */
function pathTo(frames, frame) {
  const path = [];
  for (let f = frame; f && path.length < 20; f = frames.get(f.parentId)) {
    path.unshift(f);
    if (f.main) return path;
  }
  return null;
}

/** Throws unless the frame's own site and every page around it are approved. */
function requireFrame(frames, frame, sites) {
  const path = frame && pathTo(frames, frame);
  if (!path) throw new Error("That frame is gone. Read the page again.");
  requireSite(path[0].url, sites);
  for (const f of path.slice(1)) {
    if (!f.site) throw new Error("That frame does not say which site it comes from, so it cannot be used.");
    if (!sites.includes(f.site)) throw fault(`${f.site} is not approved`, { needsSite: f.site, embeddedIn: path[0].site });
  }
  return path;
}

// ─── Waiting ────────────────────────────────────────────────────────────────

/** Run code where the page's scripts cannot fake the answers. */
async function inFrame(tabId, frame, fn, ...args) {
  const { executionContextId: contextId } = await cdp(tabId, "Page.createIsolatedWorld", { frameId: frame.id, worldName: "leadgen" }, frame.session);
  const { result, exceptionDetails } = await cdp(tabId, "Runtime.evaluate", {
    contextId, expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true,
  }, frame.session);
  if (exceptionDetails) throw new Error("The page could not be inspected.");
  return result.value;
}

/** What the tab shows before an action, to tell afterwards whether it moved. */
async function before(tabId) {
  const { loaderId, url } = mainOf(await framesOf(tabId));
  return { loaderId, url, at: Date.now() };
}

/** Wait until the page has loaded, its requests have answered and its content has stopped changing. */
async function settle(tabId, was) {
  const state = attached.get(tabId);
  const began = Date.now();
  await sleep(300);
  let tab;
  while ((tab = await chrome.tabs.get(tabId).catch(() => null)) && tab.status !== "complete" && Date.now() - began < 15_000) await sleep(250);
  const changing = () => inFrame(tabId, mainOf(frames), () => new Promise((resolve) => {
    const watch = new MutationObserver(() => done(true));
    const done = (answer) => { watch.disconnect(); resolve(answer); };
    watch.observe(document, { childList: true, characterData: true, subtree: true });
    setTimeout(() => done(false), 350);
  }));
  let frames;
  // Some pages never stop (tickers, chat), so this part is short.
  for (const until = Date.now() + 6000; tab && Date.now() < until;) {
    try {
      frames = await framesOf(tabId);
      const moving = await Promise.race([changing(), sleep(2000).then(() => false)]);
      const waiting = [...(state?.requests.values() ?? [])].some((at) => at >= was.at);
      if (!moving && !waiting) break;
      await sleep(150);
    } catch {
      await sleep(250); // it moved to another page meanwhile
      if (stoppedByUser) break;
    }
    tab = await chrome.tabs.get(tabId).catch(() => null);
  }
  await owning.catch(() => {});
  const seen = { dialogs: state?.dialogs.splice(0) ?? [], opened: state?.opened.splice(0) ?? [] };
  // A new tab that was only a file has closed again.
  const live = (await owned()).map((t) => t.id);
  seen.opened = seen.opened.filter((id) => live.includes(id));
  if (lastDiscard >= was.at && !seen.dialogs.some((d) => d.startsWith("download"))) seen.dialogs.push("download: a file in a new tab");
  if (!live.includes(tabId)) return { tabId, url: "", closed: true, changed: true, ...seen };
  const now = mainOf(await framesOf(tabId));
  return {
    tabId, url: now.url, changed: now.loaderId !== was.loaderId || now.url !== was.url,
    ...((await chrome.tabs.get(tabId)).status !== "complete" && { loading: true }), ...seen,
  };
}

async function go(tabId, url, sites) {
  requireSite(url, sites);
  const was = await before(tabId);
  const { errorText, isDownload } = await cdp(tabId, "Page.navigate", { url });
  if (errorText && errorText !== "net::ERR_ABORTED") throw new Error(`Could not open the page: ${errorText}. Check the address, or try another page.`);
  const now = await settle(tabId, was);
  if (isDownload || (errorText && !now.changed)) {
    throw new Error("That address did not open as a page. It may be a file to download, which is not supported, or the page you are on asked to keep you there.");
  }
  return now;
}

// ─── Reading ────────────────────────────────────────────────────────────────

const isSecret = (words) => SECRET.test(words
  .replace(/([a-z])([A-Z])/g, "$1 $2").normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "")
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim());

/** The accessibility tree as indented lines, with a [number] on what can be used. */
function render(nodes, number) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lines = [];
  const text = (v) => String(v?.value ?? "").replace(/\s+/g, " ").trim();
  const main = nodes.find((n) => !n.ignored && text(n.role) === "main");
  const propOf = (node, key) => node.properties?.find((p) => p.name === key)?.value?.value;
  const optionsIn = (node) => (node.childIds ?? []).flatMap((id) => {
    const child = byId.get(id);
    return !child ? [] : text(child.role) === "option" ? [`${text(child.name)}${propOf(child, "disabled") ? " (disabled)" : ""}`] : optionsIn(child);
  });
  const walk = (node, depth, said) => {
    const role = text(node.role);
    if (role === "InlineTextBox" || (node === main && depth > 0)) return;
    const name = text(node.name);
    let next = depth;
    if (role === "StaticText") {
      // In pieces, so that no line is longer than a part of the page.
      if (!node.ignored && name && !said.includes(name)) for (const piece of name.match(/.{1,2000}/gsu)) lines.push("  ".repeat(depth) + piece);
      return;
    }
    if (!node.ignored) {
      const usable = (INTERACTIVE.has(role) || PICKERS.has(role)) && node.backendDOMNodeId;
      const value = text(node.value);
      if (usable || (name && role !== "generic")) {
        const prop = (key) => propOf(node, key);
        // A native dropdown: one line, not one for every country in the world.
        const list = role === "combobox" && (node.childIds ?? []).some((id) => text(byId.get(id)?.role) === "MenuListPopup");
        let line = `${role}${name ? ` "${name.slice(0, 300)}"` : ""}`;
        if (value) line += isSecret(name) ? " value=(hidden)" : ` value="${value.slice(0, 300)}"`;
        if (prop("checked") === "true") line += " checked";
        if (prop("selected") === true) line += " selected";
        if (prop("expanded") !== undefined && !list) line += prop("expanded") ? " expanded" : " collapsed";
        if (prop("required")) line += " required";
        if (prop("invalid") && prop("invalid") !== "false") line += " invalid";
        if (prop("disabled")) line += " disabled";
        if (list) {
          const options = optionsIn(node);
          line += ` options: ${options.slice(0, 12).join(" | ").slice(0, 600)}${options.length > 12 ? ` | and ${options.length - 12} more` : ""}`;
        }
        if (usable) line += ` [${number(node.backendDOMNodeId)}]`;
        lines.push("  ".repeat(depth) + line);
        if (list || PICKERS.has(role)) return;
        next = depth + 1;
        said = `${name} ${value}`;
      }
    }
    for (const id of node.childIds ?? []) if (byId.has(id)) walk(byId.get(id), next, said);
  };
  const root = nodes.find((n) => !n.parentId);
  // The content first: on many sites the menus alone fill the first part.
  if (main) walk(main, 0, "");
  if (root && root !== main) walk(root, main ? 1 : 0, "");
  return lines;
}

/** Cut between lines: half an element number would be the number of something else. */
function inParts(lines) {
  const parts = [""];
  for (const line of lines) {
    if (parts.at(-1) && parts.at(-1).length + line.length + 1 > PAGE_CHARS) parts.push("");
    parts[parts.length - 1] += `${parts.at(-1) && "\n"}${line}`;
  }
  return parts;
}

/** The outline of a page or frame, and fresh numbers for what can be used in it. */
async function outline(tabId, frameNumber, sites) {
  const state = await attach(tabId);
  await Promise.allSettled(state.starting.splice(0));
  const frames = await framesOf(tabId);
  const frame = frameNumber ? frames.get(state.frameIds[frameNumber - 1]) : mainOf(frames);
  if (!frame) throw new Error(`There is no frame ${frameNumber} now. Read the page with frame 0 to see its frames.`);
  requireFrame(frames, frame, sites);
  const { nodes } = await cdp(tabId, "Accessibility.getFullAXTree", frame.main ? {} : { frameId: frame.id }, frame.session);

  const old = new Map();
  for (const [ref, e] of state.refs) if (e.frameId === frame.id && e.loaderId === frame.loaderId) old.set(e.node, ref);
  const refs = new Map();
  const lines = render(nodes, (node) => {
    const ref = old.get(node) ?? nextRef++;
    refs.set(ref, { frameId: frame.id, loaderId: frame.loaderId, node });
    return ref;
  });
  // It may have navigated while it was being read.
  const after = await framesOf(tabId);
  requireFrame(after, after.get(frame.id), sites);
  if (after.get(frame.id).loaderId !== frame.loaderId) throw new Error("The page changed while it was being read. Read it again.");
  for (const [ref, e] of state.refs) if (e.frameId === frame.id || !after.has(e.frameId)) state.refs.delete(ref);
  for (const [ref, e] of refs) state.refs.set(ref, e);
  return { state, frame, frames: after, lines };
}

/** Frames big enough to matter, so trackers stay out of the list. */
async function visibleFrames(tabId, state, frames) {
  const list = [];
  for (const f of frames.values()) {
    if (f.main || !f.site || !pathTo(frames, f)) continue;
    try {
      const { width, height } = (await ownerBox(tabId, frames, f)).model;
      if (width < 30 || height < 30) continue;
    } catch { continue; } // not displayed
    if (!state.frameIds.includes(f.id)) state.frameIds.push(f.id);
    list.push({ frame: state.frameIds.indexOf(f.id) + 1, site: f.site });
  }
  return list;
}

// ─── Elements ───────────────────────────────────────────────────────────────

/** Like inFrame, with an element as `this`. */
async function inElement(tabId, frame, node, fn, ...args) {
  const { executionContextId } = await cdp(tabId, "Page.createIsolatedWorld", { frameId: frame.id, worldName: "leadgen" }, frame.session);
  const { object } = await cdp(tabId, "DOM.resolveNode", { backendNodeId: node, executionContextId }, frame.session);
  const { result, exceptionDetails } = await cdp(tabId, "Runtime.callFunctionOn", {
    objectId: object.objectId, functionDeclaration: fn.toString(), returnByValue: true,
    arguments: args.map((value) => ({ value })),
  }, frame.session);
  if (exceptionDetails) throw new Error("The element could not be inspected.");
  return result.value;
}

/** What an element is, by its markup rather than by what the page calls it. */
const FACTS = function () {
  const attr = (name) => this.getAttribute(name) ?? "";
  const tag = this.localName;
  const type = tag === "input" || tag === "button" ? this.type : "";
  const submits = Boolean(this.form) && (type === "submit" || type === "image");
  const typed = (tag === "input" && !/^(button|submit|reset|image|checkbox|radio|file|hidden)$/.test(type)) || tag === "textarea";
  let sendsTo = "";
  if (this.form && (submits || typed)) {
    // Through the prototype: a field named "getAttribute" would otherwise replace it.
    const action = (submits && attr("formaction")) || Element.prototype.getAttribute.call(this.form, "action") || "";
    try { sendsTo = new URL(action, this.baseURI).href; } catch { sendsTo = action; }
  }
  return {
    tag, type, sendsTo,
    href: tag === "a" && typeof this.href === "string" ? this.href : "",
    download: this.hasAttribute("download"),
    disabled: this.matches(":disabled, [aria-disabled=true]"),
    editable: typed || this.isContentEditable === true,
    inTabList: this.closest("[role=tablist]") !== null,
    inSelect: tag !== "select" && this.closest("select") !== null,
    ...(tag === "select" && {
      multiple: this.multiple,
      options: [...this.options].slice(0, 1000).map((o) => ({ label: o.label.replace(/\s+/g, " ").trim(), disabled: o.matches(":disabled") })),
    }),
    // One box per digit is how codes are asked for.
    digit: typed && this.maxLength === 1 && (/^(tel|number)$/.test(type) || /numeric|decimal/.test(attr("inputmode")) || /\d|\\d/.test(attr("pattern"))),
    words: [type, attr("autocomplete"), attr("name"), attr("id"), attr("placeholder"), attr("aria-label"), attr("title"),
      ...[...(this.labels ?? [])].map((l) => l.textContent)].join(" | "),
  };
};

/** Look an element up again, as it is now. Throws if the page moved on. */
async function look(tabId, ref, sites) {
  const state = await attach(tabId);
  const frames = await framesOf(tabId);
  const entry = state.refs.get(ref);
  const frame = entry && frames.get(entry.frameId);
  if (!frame || frame.loaderId !== entry.loaderId) {
    throw new Error(`Element ${ref} is not on the page as last read in this tab. Read the page again, then use a number from that reading.`);
  }
  const path = requireFrame(frames, frame, sites);
  try {
    const { nodes } = await cdp(tabId, "Accessibility.getPartialAXTree", { backendNodeId: entry.node, fetchRelatives: false }, frame.session);
    const ax = nodes.find((n) => n.backendDOMNodeId === entry.node);
    const { words, digit, ...facts } = await inElement(tabId, frame, entry.node, FACTS);
    const name = ax?.name?.value ?? "";
    return {
      frames, path, frame, node: entry.node,
      element: {
        role: ax?.role?.value ?? "", name, ...facts, secret: digit || words.split(" | ").concat(name).some(isSecret),
        site: path.at(-1).site, embeddedIn: path.length > 1 ? path[0].site : null,
      },
    };
  } catch (err) {
    throw new Error(`Element ${ref} is gone. Read the page again. (${plain(err.message)})`);
  }
}

/** The user approved a particular element; refuse if it has since become another. */
async function lookSame(tabId, ref, sites, expect) {
  const found = await look(tabId, ref, sites);
  if (JSON.stringify(found.element) !== JSON.stringify(expect)) {
    throw new Error(`Element ${ref} changed after it was checked. Read the page again.`);
  }
  if (found.element.disabled) throw new Error("That element is disabled. Something else on the page must be filled in or chosen first.");
  return found;
}

// ─── Places ─────────────────────────────────────────────────────────────────

const ownerOf = async (tabId, frames, frame) =>
  (await cdp(tabId, "DOM.getFrameOwner", { frameId: frame.id }, frames.get(frame.parentId).session)).backendNodeId;
const ownerBox = async (tabId, frames, frame) =>
  cdp(tabId, "DOM.getBoxModel", { backendNodeId: await ownerOf(tabId, frames, frame) }, frames.get(frame.parentId).session);

/** Where a frame's top left corner is in the tab. Chrome measures within a process, so steps add up. */
async function offsetOf(tabId, frames, frame) {
  if (frame.main) return { x: 0, y: 0 };
  const { model } = await ownerBox(tabId, frames, frame);
  const outer = await offsetOf(tabId, frames, frames.get(frames.get(frame.parentId).root));
  return { x: outer.x + model.content[0], y: outer.y + model.content[1] };
}

/** The middle of an element, in the tab. Null if it has no size. */
async function middleOf(tabId, { frames, frame, node }) {
  const quadsOf = async (target) => {
    const { quads } = await cdp(tabId, "DOM.getContentQuads", target, frame.session).catch(() => ({ quads: [] }));
    return quads.find((q) => Math.abs((q[2] - q[0]) * (q[5] - q[1])) >= 1);
  };
  let quad = await quadsOf({ backendNodeId: node });
  if (!quad) {
    // A styled checkbox is often hidden, with its label drawn instead.
    const { object } = await cdp(tabId, "DOM.resolveNode", { backendNodeId: node }, frame.session);
    const { result } = await cdp(tabId, "Runtime.callFunctionOn", {
      objectId: object.objectId, functionDeclaration: "function () { return this.labels?.[0] ?? null; }",
    }, frame.session);
    if (result.objectId) quad = await quadsOf({ objectId: result.objectId });
  }
  if (!quad) return null;
  const base = await offsetOf(tabId, frames, frames.get(frame.root));
  return {
    x: Math.round(base.x + (quad[0] + quad[2] + quad[4] + quad[6]) / 4),
    y: Math.round(base.y + (quad[1] + quad[3] + quad[5] + quad[7]) / 4),
  };
}

/** True if a click there lands on the element. Otherwise what is in the way. */
const HIT = function (x, y) {
  let hit = this.ownerDocument.elementFromPoint(x, y);
  for (let inner; (inner = hit?.shadowRoot?.elementFromPoint(x, y)) && inner !== hit;) hit = inner;
  if (!hit) return "it is outside the visible part of the page";
  if (hit.closest("label")?.control === this) return true;
  for (let n = hit; n; n = n.parentNode ?? n.host) if (n === this) return true;
  return `${hit.localName} "${(hit.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80)}" covers it`;
};

/** An element, then the frames around it from the inside out, each with the document it is in. */
async function layers(tabId, { frames, path, frame, node }) {
  const list = [{ frame, node }];
  for (let i = path.length - 1; i > 0; i--) list.push({ frame: path[i - 1], node: await ownerOf(tabId, frames, path[i]) });
  return list;
}

/** True when the cursor is in this element: also in this frame, not just last seen there. */
async function focused(tabId, found) {
  for (const { frame, node } of await layers(tabId, found)) {
    if (!await inElement(tabId, frame, node, function () { return this.getRootNode().activeElement === this; })) return false;
  }
  return true;
}

// ─── Actions ────────────────────────────────────────────────────────────────

const ACTIONS = {
  async version() {
    return chrome.runtime.getManifest().version;
  },

  async tabs() {
    return (await owned()).map((t) => ({ tabId: t.id, url: t.url }));
  },

  async open({ url, sites }) {
    requireSite(url, sites);
    const [mine] = await owned();
    // Its own window, unfocused, so it never takes over the tab the user is in.
    const tab = mine
      ? await chrome.tabs.create({ windowId: mine.windowId, url: "about:blank" })
      : (await chrome.windows.create({ url: "about:blank", focused: false })).tabs[0];
    await own(tab);
    try {
      await attach(tab.id);
      return await go(tab.id, url, sites);
    } catch (err) {
      // Nothing opened in it, so do not leave an empty tab behind.
      if (!stoppedByUser) await chrome.tabs.remove(tab.id).catch(() => {});
      throw err;
    }
  },

  async navigate({ tabId, url, sites }) {
    await attach(tabId);
    return go(tabId, url, sites);
  },

  async read({ tabId, part = 1, frame: number = 0, sites }) {
    const { state, frame, frames, lines } = await outline(tabId, number, sites);
    const parts = inParts(lines);
    if (part > parts.length) throw new Error(`This page has only ${parts.length} part${parts.length > 1 ? "s" : ""} now.`);
    return { url: frame.url, text: parts[part - 1], part, parts: parts.length, frames: frame.main ? await visibleFrames(tabId, state, frames) : [] };
  },

  async find({ tabId, text, frame: number = 0, sites }) {
    const { frame, lines } = await outline(tabId, number, sites);
    const wanted = text.toLowerCase().replace(/\s+/g, " ").trim();
    const hits = lines.map((l) => l.trim()).filter((l) => l.toLowerCase().includes(wanted));
    const shown = [];
    for (let size = 0; shown.length < Math.min(hits.length, 30) && (size += hits[shown.length].length) < PAGE_CHARS / 2;) shown.push(hits[shown.length]);
    return { url: frame.url, matches: hits.length, text: shown.join("\n") };
  },

  async wait({ tabId, text, sites }) {
    await attach(tabId);
    const wanted = text.toLowerCase().replace(/\s+/g, " ").trim();
    let url = "";
    for (const until = Date.now() + 15_000; ;) {
      const frames = await framesOf(tabId);
      const frame = mainOf(frames);
      requireFrame(frames, frame, sites);
      url = frame.url;
      const found = await inFrame(tabId, frame, (w) => (document.body?.innerText ?? "").toLowerCase().replace(/\s+/g, " ").includes(w), wanted).catch(() => false);
      if (found || Date.now() > until || stoppedByUser) return { url, found };
      await sleep(500);
    }
  },

  async describe({ tabId, ref, sites }) {
    return (await look(tabId, ref, sites)).element;
  },

  async click({ tabId, ref, expect, sites }) {
    await attach(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const was = await before(tabId);
    const found = await lookSame(tabId, ref, sites, expect);
    const { element, frame, frames } = found;
    if (element.type === "file") throw new Error("Uploading files is not supported. The user must do it.");
    if (element.tag === "select" || element.inSelect) throw new Error("This is a dropdown list. Use select_option on the list instead.");
    await cdp(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId: found.node }, frame.session).catch(() => {});
    // Smooth scrolling and animations: wait until it stays in one place.
    let at = await middleOf(tabId, found);
    for (let i = 0; at && i < 15; i++) {
      await sleep(100);
      const next = await middleOf(tabId, found);
      const still = next && next.x === at.x && next.y === at.y;
      at = next;
      if (still) break;
    }
    if (!at) throw new Error("That element is not visible. It may be in a menu that has to be opened first.");
    // Moving there first, so that anything the page shows on hover is there for the check.
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    // Something drawn on top would get the click the user approved for this.
    for (const layer of await layers(tabId, found)) {
      const base = await offsetOf(tabId, frames, layer.frame);
      const hit = await inElement(tabId, layer.frame, layer.node, HIT, at.x - base.x, at.y - base.y);
      if (hit !== true) throw new Error(`It was not clicked: ${hit}. If that is a banner or dialog, close it first. Otherwise read the page again.`);
    }
    const mouse = { ...at, button: "left", clickCount: 1 };
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", ...mouse });
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", ...mouse });
    return settle(tabId, was);
  },

  async type({ tabId, ref, text, submit, expect, sites }) {
    await attach(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const was = await before(tabId);
    const found = await lookSame(tabId, ref, sites, expect);
    const { element, frame, node } = found;
    if (element.secret) throw new Error("Passwords, card details and codes are for the user to enter.");
    if (!element.editable) throw new Error("That is not a text field. Read the page again and choose a textbox.");
    await cdp(tabId, "DOM.focus", { backendNodeId: node }, frame.session);
    // Focus takes a moment to reach the pages around a frame.
    for (let i = 0; i < 10 && !await focused(tabId, found); i++) await sleep(50);
    if (!await focused(tabId, found)) throw new Error("The page moved the cursor elsewhere, so nothing was typed.");
    const valueNow = () => inElement(tabId, frame, node, function () { return String(this.value ?? this.innerText ?? "").slice(0, 2000); });
    const old = await valueNow();
    const key = (type, more) => cdp(tabId, "Input.dispatchKeyEvent", { type, ...more });
    if (/^(date|time|month|week|datetime-local|range|color)$/.test(element.type)) {
      // These are pickers, which ignore typed text.
      const took = await inElement(tabId, frame, node, function (value) {
        const was = this.value;
        this.value = value;
        if (this.value !== value) { this.value = was; return false; }
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }, text);
      if (!took) {
        const like = { date: "2027-01-31", time: "14:30", month: "2027-01", week: "2027-W05", "datetime-local": "2027-01-31T14:30", color: "#ff0000" }[element.type];
        throw new Error(`This ${element.type} field did not accept that. ${like ? `Write it like ${like}, within` : "Use a number within"} the range the page allows.`);
      }
    } else {
      await key("rawKeyDown", { commands: ["selectAll"] });
      // That key press reaches the page's scripts, which could move the cursor.
      if (!await focused(tabId, found)) throw new Error("The page moved the cursor elsewhere, so nothing was typed.");
      if (text) await cdp(tabId, "Input.insertText", { text });
      else {
        const erase = { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 };
        await key("rawKeyDown", erase);
        await key("keyUp", erase);
      }
    }
    const now = await valueNow().catch(() => null); // null: typing replaced the field
    if (now !== null && now === old && now.trim() !== text.trim()) {
      throw new Error(`The field did not take the text. It still contains "${now.slice(0, 200)}".`);
    }
    if (submit) {
      if (!await focused(tabId, found)) throw new Error("The text was typed, but the page moved the cursor, so Enter was not pressed. Read the page again.");
      const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      await key("keyDown", { ...enter, text: "\r" });
      await key("keyUp", enter);
    }
    const moved = await settle(tabId, was);
    // A phone or money field may reformat what was typed.
    return now !== null && now.trim() !== text.trim() ? { ...moved, fieldNow: now.slice(0, 300) } : moved;
  },

  async select({ tabId, ref, index, label, expect, sites }) {
    await attach(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const was = await before(tabId);
    const { element, frame, node } = await lookSame(tabId, ref, sites, expect);
    if (element.tag !== "select") throw new Error("That is not a dropdown list.");
    if (element.secret) throw new Error("Passwords, card details and codes are for the user to enter.");
    await cdp(tabId, "DOM.focus", { backendNodeId: node }, frame.session).catch(() => {});
    const took = await inElement(tabId, frame, node, function (i, wanted) {
      const option = this.options[i];
      if (!option || option.label.replace(/\s+/g, " ").trim() !== wanted || option.matches(":disabled")) return false;
      if (option.selected) return true;
      option.selected = true; // in a multiple-choice list this keeps the others
      this.dispatchEvent(new Event("input", { bubbles: true }));
      this.dispatchEvent(new Event("change", { bubbles: true }));
      return option.selected;
    }, index, label);
    if (!took) throw new Error("The list did not take that choice. Read the page again.");
    return settle(tabId, was);
  },

  async scroll({ tabId, direction, sites }) {
    await attach(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const was = await before(tabId);
    const frames = await framesOf(tabId);
    requireFrame(frames, mainOf(frames), sites);
    const scrolled = await inFrame(tabId, mainOf(frames), (sign) => {
      // Many apps scroll a panel rather than the page.
      for (let n = document.elementFromPoint(innerWidth / 2, innerHeight / 2); ; n = n.parentElement) {
        const box = n && n !== document.body && n !== document.documentElement ? n : document.scrollingElement;
        if (!box) return false;
        if (box !== document.scrollingElement && !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
        const from = box.scrollTop;
        box.scrollBy({ top: sign * 0.9 * box.clientHeight, behavior: "instant" });
        if (Math.abs(box.scrollTop - from) >= 1) return true;
        if (box === document.scrollingElement) return false;
      }
    }, direction === "up" ? -1 : 1);
    return { ...await settle(tabId, was), scrolled };
  },
};
