// The Chrome half of the Leadgen browser agent. Commands arrive from the native
// host; pages are driven through chrome.debugger (the DevTools protocol).
//
// Two rules are enforced here, because only here are they free of races:
//   - it touches only tabs it opened, or that those tabs opened;
//   - every command names the approved sites, checked against the page that is
//     really loaded just before acting.

const HOST = "com.leadgen.browser";
const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "tab",
  "menuitem", "menuitemcheckbox", "menuitemradio", "option", "slider", "spinbutton", "treeitem",
]);
const PAGE_CHARS = 8000;

/** tabId -> what the last read saw. Present only while the debugger is attached. */
const attached = new Map();
let port = null;
let stoppedByUser = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdp = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);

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

async function onMessage({ id, action, params }) {
  if (action === "release") return release();
  const from = port;
  let reply;
  try {
    if (stoppedByUser) throw new Error("The user stopped the browser agent from Chrome.");
    if (!Object.hasOwn(ACTIONS, action)) throw new Error(`Unknown action ${action}`);
    reply = { id, result: await ACTIONS[action](params) };
  } catch (err) {
    reply = { id, error: err.message, needsSite: err.needsSite };
  }
  if (port === from) port?.postMessage(reply);
}

/** The agent has gone: let go of the pages, and leave the tabs for the user. */
async function release() {
  stoppedByUser = false;
  const ids = [...attached.keys()];
  attached.clear();
  await Promise.allSettled(ids.map((tabId) => chrome.debugger.detach({ tabId })));
}

// ─── Tabs ───────────────────────────────────────────────────────────────────

async function owned() {
  const { tabIds = [] } = await chrome.storage.session.get("tabIds");
  const live = await Promise.all(tabIds.map((id) => chrome.tabs.get(id).catch(() => null)));
  return live.filter(Boolean);
}

async function own(tab) {
  const mine = await owned();
  await chrome.storage.session.set({ tabIds: [...mine.map((t) => t.id), tab.id] });
  const sibling = mine.find((t) => t.windowId === tab.windowId && t.groupId !== -1);
  const groupId = await chrome.tabs.group(sibling
    ? { tabIds: tab.id, groupId: sibling.groupId }
    : { tabIds: tab.id, createProperties: { windowId: tab.windowId } });
  await chrome.tabGroups.update(groupId, { title: "Leadgen", color: "blue" });
}

chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId && attached.has(tab.openerTabId)) await own(tab);
});

async function attach(tabId) {
  const mine = (await owned()).map((t) => t.id);
  if (!mine.includes(tabId)) throw new Error(`Tab ${tabId} does not belong to the agent. Its tabs: ${mine.join(", ") || "none"}.`);
  if (attached.has(tabId)) return attached.get(tabId);
  await chrome.debugger.attach({ tabId }, "1.3");
  const state = { loaderId: null, refs: new Set(), dialogs: [] };
  attached.set(tabId, state);
  await cdp(tabId, "Page.enable");
  await cdp(tabId, "DOM.enable");
  await cdp(tabId, "Accessibility.enable");
  // Lets focus work while the user is busy in another window.
  await cdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true });
  return state;
}

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  attached.delete(tabId);
  // "Cancel" on Chrome's debugging bar is the user's stop button.
  if (reason === "canceled_by_user") stoppedByUser = true;
});

chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  if (method !== "Page.javascriptDialogOpening") return;
  // An open dialog freezes the page. Dismissing is the answer that does nothing.
  attached.get(tabId)?.dialogs.push(`${params.type}: ${params.message}`.slice(0, 300));
  cdp(tabId, "Page.handleJavaScriptDialog", { accept: params.type === "alert" }).catch(() => {});
});

// ─── Sites ──────────────────────────────────────────────────────────────────

/** Kept the same as siteOf in src/server/browser/agent.ts. */
function siteOf(url) {
  const u = URL.parse(url);
  return u && /^https?:$/.test(u.protocol) ? u.host.replace(/^www\./, "") : null;
}

function requireSite(url, sites) {
  const site = siteOf(url);
  if (!site) throw new Error("No web page is loaded in this tab, or it failed to load.");
  if (!sites.includes(site)) throw Object.assign(new Error(`${site} is not approved`), { needsSite: site });
}

/** The page loaded right now, if its site is approved. */
async function approvedFrame(tabId, sites) {
  const { frameTree } = await cdp(tabId, "Page.getFrameTree");
  requireSite(frameTree.frame.url, sites);
  return frameTree.frame;
}

async function settle(tabId) {
  await sleep(400);
  for (let i = 0; i < 60; i++) {
    if ((await chrome.tabs.get(tabId)).status === "complete") break;
    await sleep(250);
  }
  const state = attached.get(tabId);
  const { frameTree } = await cdp(tabId, "Page.getFrameTree");
  return { tabId, url: frameTree.frame.url, dialogs: state ? state.dialogs.splice(0) : [] };
}

async function go(tabId, url, sites) {
  requireSite(url, sites);
  const { errorText } = await cdp(tabId, "Page.navigate", { url });
  if (errorText && errorText !== "net::ERR_ABORTED") throw new Error(`Could not open the page: ${errorText}`);
  return settle(tabId);
}

// ─── Reading ────────────────────────────────────────────────────────────────

/** The accessibility tree as indented lines, with a [ref] on what can be used. */
function render(nodes, refs) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lines = [];
  const text = (v) => String(v?.value ?? "").replace(/\s+/g, " ").trim();
  const main = nodes.find((n) => !n.ignored && text(n.role) === "main");
  const walk = (node, depth, said) => {
    const role = text(node.role);
    if (role === "InlineTextBox" || (node === main && depth > 0)) return;
    const name = text(node.name);
    let next = depth;
    if (role === "StaticText") {
      if (!node.ignored && name && !said.includes(name)) lines.push("  ".repeat(depth) + name);
      return;
    }
    if (!node.ignored) {
      const usable = INTERACTIVE.has(role) && node.backendDOMNodeId;
      const value = text(node.value);
      if (usable || (name && role !== "generic")) {
        const prop = (key) => node.properties?.find((p) => p.name === key)?.value?.value;
        let line = `${role}${name ? ` "${name.slice(0, 300)}"` : ""}`;
        if (value) line += ` value="${value.slice(0, 300)}"`;
        if (prop("checked") === "true") line += " checked";
        if (prop("disabled")) line += " disabled";
        if (usable) {
          refs.add(node.backendDOMNodeId);
          line += ` [${node.backendDOMNodeId}]`;
        }
        lines.push("  ".repeat(depth) + line);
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
  return lines.join("\n");
}

// ─── Elements ───────────────────────────────────────────────────────────────

/** Runs in an isolated world, where the page's scripts cannot fake the answers. */
async function inElement(tabId, frameId, ref, fn, ...args) {
  const { executionContextId } = await cdp(tabId, "Page.createIsolatedWorld", { frameId, worldName: "leadgen" });
  const { object } = await cdp(tabId, "DOM.resolveNode", { backendNodeId: ref, executionContextId });
  const { result, exceptionDetails } = await cdp(tabId, "Runtime.callFunctionOn", {
    objectId: object.objectId, functionDeclaration: fn.toString(), returnByValue: true,
    arguments: args.map((value) => ({ value })),
  });
  if (exceptionDetails) throw new Error("The element could not be inspected.");
  return result.value;
}

/** Look an element up again, as it is now. Throws if the page moved on. */
async function look(tabId, ref, sites) {
  const state = await attach(tabId);
  const frame = await approvedFrame(tabId, sites);
  if (state.loaderId !== frame.loaderId || !state.refs.has(ref)) {
    throw new Error(`Element ${ref} is not on the page as last read. Read the page again.`);
  }
  try {
    const { nodes } = await cdp(tabId, "Accessibility.getPartialAXTree", { backendNodeId: ref, fetchRelatives: false });
    const node = nodes.find((n) => n.backendDOMNodeId === ref);
    const facts = await inElement(tabId, frame.id, ref, function () {
      const field = `${this.getAttribute("type") ?? ""} ${this.getAttribute("autocomplete") ?? ""}`.toLowerCase();
      return {
        tag: this.localName,
        href: this.localName === "a" ? this.href : "",
        secret: /password|cc-|one-time-code/.test(field),
      };
    });
    return { frame, element: { role: node?.role?.value ?? "", name: node?.name?.value ?? "", ...facts } };
  } catch (err) {
    throw new Error(`Element ${ref} is gone. Read the page again. (${err.message})`);
  }
}

/** The user approved a particular element; refuse if it has since become another. */
async function lookSame(tabId, ref, sites, expect) {
  const found = await look(tabId, ref, sites);
  if (JSON.stringify(found.element) !== JSON.stringify(expect)) {
    throw new Error(`Element ${ref} changed after it was checked. Read the page again.`);
  }
  return found;
}

// ─── Actions ────────────────────────────────────────────────────────────────

const ACTIONS = {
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
    await attach(tab.id);
    return go(tab.id, url, sites);
  },

  async navigate({ tabId, url, sites }) {
    await attach(tabId);
    return go(tabId, url, sites);
  },

  async read({ tabId, offset = 0, sites }) {
    const state = await attach(tabId);
    const frame = await approvedFrame(tabId, sites);
    const refs = new Set();
    const { nodes } = await cdp(tabId, "Accessibility.getFullAXTree");
    const page = render(nodes, refs);
    // It may have navigated while it was being read.
    if ((await approvedFrame(tabId, sites)).loaderId !== frame.loaderId) {
      throw new Error("The page changed while it was being read. Read it again.");
    }
    state.loaderId = frame.loaderId;
    state.refs = refs;
    const end = offset + PAGE_CHARS;
    return { url: frame.url, text: page.slice(offset, end), nextOffset: end < page.length ? end : null };
  },

  async describe({ tabId, ref, sites }) {
    return (await look(tabId, ref, sites)).element;
  },

  async click({ tabId, ref, expect, sites }) {
    await attach(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const { frame } = await lookSame(tabId, ref, sites, expect);
    await cdp(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId: ref });
    const { quads } = await cdp(tabId, "DOM.getContentQuads", { backendNodeId: ref });
    if (!quads.length) throw new Error("That element is not visible.");
    const [q] = quads;
    const x = Math.round((q[0] + q[2] + q[4] + q[6]) / 4);
    const y = Math.round((q[1] + q[3] + q[5] + q[7]) / 4);
    // Something drawn on top would get the click the user approved for this.
    const hits = await inElement(tabId, frame.id, ref, function (px, py) {
      let hit = document.elementFromPoint(px, py);
      while (hit?.shadowRoot?.elementFromPoint(px, py) && hit.shadowRoot.elementFromPoint(px, py) !== hit) {
        hit = hit.shadowRoot.elementFromPoint(px, py);
      }
      if (hit?.closest("label")?.control === this) return true;
      for (let n = hit; n; n = n.parentNode ?? n.host) if (n === this) return true;
      return false;
    }, x, y);
    if (!hits) throw new Error("Something else covers that element, so it was not clicked.");
    const mouse = { x, y, button: "left", clickCount: 1 };
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", ...mouse });
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", ...mouse });
    return settle(tabId);
  },

  async type({ tabId, ref, text, submit, expect, sites }) {
    await attach(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const { frame, element } = await lookSame(tabId, ref, sites, expect);
    if (element.secret) throw new Error("Passwords, card details and codes are for the user to enter.");
    await cdp(tabId, "DOM.focus", { backendNodeId: ref });
    const focused = () => inElement(tabId, frame.id, ref, function () { return this.getRootNode().activeElement === this; });
    if (!await focused()) throw new Error("The page moved the cursor elsewhere, so nothing was typed.");
    const key = (type, more) => cdp(tabId, "Input.dispatchKeyEvent", { type, ...more });
    await key("rawKeyDown", { commands: ["selectAll"] });
    await cdp(tabId, "Input.insertText", { text });
    if (submit) {
      if (!await focused()) throw new Error("The page moved the cursor while typing, so Enter was not pressed.");
      const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      await key("keyDown", { ...enter, text: "\r" });
      await key("keyUp", enter);
    }
    return settle(tabId);
  },

  async scroll({ tabId, direction, sites }) {
    await attach(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const frame = await approvedFrame(tabId, sites);
    const { executionContextId: contextId } = await cdp(tabId, "Page.createIsolatedWorld", { frameId: frame.id, worldName: "leadgen" });
    await cdp(tabId, "Runtime.evaluate", { contextId, expression: `scrollBy(0, innerHeight * ${direction === "up" ? -0.9 : 0.9})` });
    return settle(tabId);
  },
};
