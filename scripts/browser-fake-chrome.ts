import { readFileSync } from "node:fs";
import vm from "node:vm";
import { errorOf, type Bridge, type Reply } from "@/server/browser/bridge";

/**
 * A stand-in for Chrome, for tests: it runs the real browser/extension/background.js
 * against made-up websites. It answers the DevTools commands the extension uses, as
 * far as the extension relies on them. It shows that the extension's own logic is
 * right, NOT that Chrome behaves as assumed: that is for browser-chrome-test.ts.
 * What it returns was compared with Chrome for Testing on 1 January 2027: roles,
 * dropdowns, date fields, frame origins, new tabs and downloads.
 */
type Handler = (el: El, page: FakePage) => void;
type Props = Record<string, string | number | boolean | Handler | [number, number, number, number]>;
const SPEED = 20;

export class El {
  parentNode: El | null = null;
  children: El[] = [];
  value = "";
  checked = false;
  private chosen = false;
  text = "";
  page!: FakePage;
  node = 0;
  shadowRoot = null;
  constructor(readonly localName: string, readonly props: Props, kids: (El | string)[]) {
    for (const k of kids) this.append(typeof k === "string" ? text(k) : k);
    this.value = String(props.value ?? "");
    this.selected = props.selected === true;
  }
  get selected() { return this.chosen; }
  set selected(on: boolean) {
    const list = this.closest("select");
    if (on && list && !list.multiple) for (const o of list.options) o.chosen = false;
    this.chosen = on;
  }
  append(...kids: El[]) { for (const k of kids) { k.parentNode = this; this.children.push(k); } this.page?.adopt(this); }
  replaceChildren(...kids: El[]) { this.children = []; this.append(...kids); }
  *all(): Generator<El> { yield this; for (const c of this.children) yield* c.all(); }
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(""); }
  get innerText() { return this.textContent; }
  get label() { return this.textContent; }
  getAttribute(name: string) { const v = this.props[name]; return v === undefined || typeof v === "function" || v === false ? null : String(v); }
  hasAttribute(name: string) { return this.getAttribute(name) !== null; }
  get type() { return String(this.props.type ?? (this.localName === "button" ? "submit" : this.localName === "input" ? "text" : "")); }
  get maxLength() { return Number(this.props.maxlength ?? -1); }
  get href() { const h = this.getAttribute("href"); return h === null ? "" : new URL(h, this.page.url).href; }
  get baseURI() { return this.page.url; }
  get multiple() { return this.props.multiple === true; }
  get isContentEditable() { return this.props.contenteditable === true; }
  get ownerDocument() { return this.page.document; }
  getRootNode() { return this.page.document; }
  get form() { return this.up((e) => e.localName === "form"); }
  get labels() { return [...this.page.root.all()].filter((e) => e.localName === "label" && e.control === this); }
  get control() { return [...this.all()].find((e) => e.localName === "input") ?? null; }
  get options() { return [...this.all()].filter((e) => e.localName === "option"); }
  up(test: (e: El) => boolean): El | null { let e: El | null = this; while (e && !test(e)) e = e.parentNode; return e; }
  closest(selector: string) {
    if (selector === "[role=tablist]") return this.up((e) => e.props.role === "tablist");
    return this.up((e) => e.localName === selector);
  }
  matches() { return this.props.disabled === true || this.props["aria-disabled"] === "true"; }
  dispatchEvent(e: { type: string }) { (this.props[`on${e.type}`] as Handler | undefined)?.(this, this.page); return true; }
  get box(): [number, number, number, number] { return (this.props.box as [number, number, number, number]) ?? [0, this.node % 1000 * 30, 200, 20]; }
  get role(): string {
    if (this.text) return "StaticText";
    if (this.props.role) return String(this.props.role);
    if (this.localName === "input") return {
      checkbox: "checkbox", submit: "button", file: "button", range: "slider", number: "spinbutton",
      date: "Date", time: "InputTime", "datetime-local": "DateTime", month: "DateTime", week: "DateTime", color: "ColorWell",
    }[this.type] ?? "textbox";
    return { a: "link", button: "button", textarea: "textbox", select: this.multiple ? "listbox" : "combobox", option: "option", h1: "heading", main: "main", iframe: "Iframe", label: "LabelText" }[this.localName] ?? "generic";
  }
  get name(): string {
    const own = this.getAttribute("aria-label") ?? this.labels[0]?.textContent;
    return own ?? (["link", "button", "option", "heading", "tab"].includes(this.role) ? this.textContent : this.text);
  }
}
const text = (t: string) => { const e = new El("#text", {}, []); e.text = t; return e; };
export const h = (tag: string, props: Props = {}, ...kids: (El | string)[]) => new El(tag, props, kids);

export class FakePage {
  root!: El;
  url = "about:blank";
  loaderId = "blank";
  origin = "null";
  frames: FakePage[] = [];
  owner: El | null = null;
  parent: FakePage | null = null;
  session = "";
  active: El | null = null;
  document: any;
  constructor(readonly tab: FakeTab, readonly id: string) { this.show("about:blank", h("body")); }
  adopt(el: El) {
    for (const e of el.all()) {
      e.page = this;
      e.node ||= ++this.tab.chrome.nextNode;
      if (e.localName === "iframe" && !this.frames.some((f) => f.owner === e)) {
        const frame = new FakePage(this.tab, `F${++this.tab.chrome.nextId}`);
        frame.owner = e;
        frame.parent = this;
        this.frames.push(frame);
        // A frame written by the page shares its origin; a sandboxed one has none, and gets its own process.
        if (e.props.srcdoc) frame.show("about:srcdoc", h("body", {}, h("button", { box: [5, 5, 50, 20], type: "button", onclick: (_, p) => p.root.append(h("p", {}, "pressed")) }, String(e.props.srcdoc))));
        else frame.load(String(e.props.src));
        frame.origin = e.props.sandbox ? "null" : e.props.srcdoc ? this.origin : new URL(frame.url).origin;
        if (e.props.sandbox || (!e.props.srcdoc && new URL(frame.url).host !== new URL(this.url).host && !e.props.sameProcess)) {
          frame.session = `S${frame.id}`;
          setTimeout(() => this.tab.emit("Target.attachedToTarget", { sessionId: frame.session, targetInfo: { type: "iframe", targetId: frame.id } }, this.session), 0);
        } else frame.session = this.session;
      }
    }
  }
  show(url: string, root: El) {
    this.url = url;
    this.origin = new URL(url).origin;
    this.loaderId = `L${++this.tab.chrome.nextId}`;
    this.frames = [];
    this.active = null;
    this.root = root;
    const page = this;
    this.document = {
      get activeElement() { return page.active; },
      get body() { return page.root; }, get documentElement() { return page.root; }, get scrollingElement() { return page.root; },
      elementFromPoint(x: number, y: number) {
        return [...page.root.all()].filter((e) => {
          const [a, b, w, d] = e.box;
          return !e.text && x >= a && x < a + w && y >= b && y < b + d;
        }).at(-1) ?? null;
      },
    };
    this.adopt(root);
  }
  load(url: string) {
    for (let i = 0; i < 5; i++) {
      const made = this.tab.chrome.website(url, this);
      if (typeof made === "string") { url = new URL(made, url).href; continue; }
      this.show(url, made);
      return;
    }
  }
  /** Top left corner, measured from `from`: the tab, or the frame its process starts at. */
  offset(from?: FakePage): [number, number] {
    if (!this.owner || this === from) return [0, 0];
    const [x, y] = this.parent!.offset(from);
    return [x + this.owner.box[0], y + this.owner.box[1]];
  }
  get localRoot(): FakePage { return this.parent && this.parent.session === this.session ? this.parent.localRoot : this; }
  *tree(): Generator<FakePage> { yield this; for (const f of this.frames) yield* f.tree(); }
}

class FakeTab {
  page: FakePage;
  status = "complete";
  attached = false;
  groupId = -1;
  constructor(readonly chrome: FakeChrome, readonly id: number, readonly openerTabId?: number) { this.page = new FakePage(this, `T${id}`); }
  get url() { return this.page.url; }
  /** Empty when the tab is created, as in Chrome, even when it is already on its way somewhere. */
  pendingUrl = "";
  get windowId() { return 1; }
  emit(method: string, params: unknown, session = "") {
    this.chrome.onEvent({ tabId: this.id, ...(session && { sessionId: session }) }, method, params);
  }
}

export class FakeChrome {
  nextNode = 0;
  nextId = 0;
  tabs = new Map<number, FakeTab>();
  onEvent: (...a: any[]) => void = () => {};
  onCreated: (t: FakeTab) => void = () => {};
  onUpdated: (id: number, change: object, t: FakeTab) => void = () => {};
  onDownload: (d: object) => void = () => {};
  /** Files on the disk. */
  saved = new Map<number, string>();
  onDetach: (s: object, reason: string) => void = () => {};
  /** DevTools commands sent, for checking what was done. */
  sent: { method: string; params: any }[] = [];
  /** Called after each command. Lets a test change a page between two steps. */
  after: (method: string, params: any) => void = () => {};
  private toExtension!: (m: unknown) => Promise<void>;
  private replies = new Map<number, (r: Reply) => void>();

  /** A page for an address, or another address to redirect to. */
  constructor(readonly website: (url: string, page: FakePage) => El | string) {
    const self = this;
    const on = (set: (f: any) => void) => ({ addListener: set });
    const store: Record<string, unknown> = {};
    const tabOf = (id: number) => { const t = self.tabs.get(id); if (!t) throw new Error(`No tab with id: ${id}.`); return t; };
    const started = Date.now();
    vm.runInNewContext(readFileSync("browser/extension/background.js", "utf8"), {
      URL, console,
      setTimeout: (f: () => void, ms: number) => setTimeout(f, ms / SPEED),
      Date: { now: () => started + (Date.now() - started) * SPEED },
      chrome: {
        runtime: {
          getManifest: () => JSON.parse(readFileSync("browser/extension/manifest.json", "utf8")),
          onInstalled: on(() => {}), onStartup: on(() => {}),
          connectNative: () => ({
            onMessage: on((f) => { self.toExtension = f; }), onDisconnect: on(() => {}),
            postMessage: (r: Reply) => { const id = Number(r.id); self.replies.get(id)?.(JSON.parse(JSON.stringify(r))); self.replies.delete(id); },
          }),
        },
        alarms: { onAlarm: on(() => {}), create() {} },
        storage: { session: { get: async () => ({ ...store }), set: async (v: object) => void Object.assign(store, v) } },
        tabGroups: { update: async () => {} },
        tabs: {
          onCreated: on((f) => { self.onCreated = f; }), onUpdated: on((f) => { self.onUpdated = f; }),
          get: async (id: number) => tabOf(id),
          create: async () => self.newTab(),
          update: async (id: number) => tabOf(id),
          remove: async (id: number) => self.closeTab(id),
          group: async ({ tabIds }: { tabIds: number }) => (tabOf(tabIds).groupId = 1),
        },
        downloads: {
          onCreated: on((f) => { self.onDownload = f; }),
          cancel: async () => { throw new Error("Download must be in progress"); }, // small files are complete at once
          search: async ({ id }: { id: number }) => (self.saved.has(id) ? [{ id, state: "complete" }] : []),
          removeFile: async (id: number) => void self.saved.delete(id),
        },
        windows: { create: async () => ({ tabs: [self.newTab()] }) },
        debugger: {
          onDetach: on((f) => { self.onDetach = f; }), onEvent: on((f) => { self.onEvent = f; }),
          attach: async ({ tabId }: { tabId: number }) => { tabOf(tabId).attached = true; },
          detach: async ({ tabId }: { tabId: number }) => { tabOf(tabId).attached = false; },
          sendCommand: async ({ tabId, sessionId = "" }: { tabId: number; sessionId?: string }, method: string, params: any) => {
            const tab = tabOf(tabId);
            if (!tab.attached) throw new Error("Debugger is not attached.");
            self.sent.push({ method, params });
            const result = await self.command(tab, sessionId, method, params);
            self.after(method, params);
            return result ?? {};
          },
        },
      },
    });
  }

  newTab(opener?: number) {
    const tab = new FakeTab(this, 900 + ++this.nextId, opener);
    this.tabs.set(tab.id, tab);
    this.onCreated(tab);
    return tab;
  }
  /** A file arrives, for one of the tabs that say so or for someone else. */
  download(url: string, tab?: FakeTab) {
    tab?.emit("Page.downloadWillBegin", { url, suggestedFilename: "file.pdf", guid: "g" });
    this.saved.set(++this.nextId, url);
    this.onDownload({ id: this.nextId, url, finalUrl: url });
  }
  /** A new tab that turns out to be a file: it closes itself, and never says what it was. */
  fileTab(opener: FakePage, url: string) {
    const tab = this.newTab(opener.tab.id);
    tab.pendingUrl = url;
    this.download(url);
    this.onUpdated(tab.id, { groupId: -1 }, tab);
    this.closeTab(tab.id);
  }
  closeTab(id: number) { this.tabs.delete(id); this.onDetach({ tabId: id }, "target_closed"); }
  /** What the user does with Cancel on Chrome's debugging bar. */
  cancel() { for (const t of this.tabs.values()) { t.attached = false; this.onDetach({ tabId: t.id }, "canceled_by_user"); } }
  popup(opener: FakePage, url: string) { this.newTab(opener.tab.id).page.load(url); }

  private press(el: El | null) {
    const page = el?.page;
    if (!el || !page || el.matches()) return;
    const label = el.closest("label")?.control;
    const on = label ?? el;
    if (on.type === "checkbox" && on.localName === "input") on.checked = !on.checked;
    for (let e: El | null = on; e; e = e.parentNode) if (typeof e.props.onclick === "function") return void e.props.onclick(e, page);
    const link = on.closest("a");
    if (link) return void page.load(link.href);
    const button = on.up((e) => e.localName === "button" || e.type === "submit");
    if (button?.form && button.type === "submit") this.submit(button.form);
  }
  private submit(form: El) { (form.props.onsubmit as Handler | undefined)?.(form, form.page); }

  private evaluate(page: FakePage, code: string) {
    class MutationObserver { observe() {} disconnect() {} }
    class Event { constructor(readonly type: string) {} }
    // The prototype method the extension uses to get past a form's own fields.
    const Element = { prototype: { getAttribute(this: El, n: string) { return El.prototype.getAttribute.call(this, n); } } };
    const quick = (f: () => void, ms: number) => setTimeout(f, ms / SPEED);
    return new Function("document", "MutationObserver", "Event", "Element", "setTimeout", "innerWidth", "innerHeight", "self", `return (${code})`)(
      page.document, MutationObserver, Event, Element, quick, 800, 600, { origin: page.origin });
  }

  private async command(tab: FakeTab, session: string, method: string, p: any): Promise<unknown> {
    const pages = [...tab.page.tree()];
    const mine = pages.filter((f) => f.session === session);
    const pageOf = (id: string) => { const f = mine.find((x) => x.id === id); if (!f) throw new Error('{"code":-32000,"message":"No frame for given id found"}'); return f; };
    const elOf = (node: number) => {
      for (const f of mine) for (const e of f.root.all()) if (e.node === node) return e;
      throw new Error('{"code":-32000,"message":"No node found for given backend id"}');
    };
    /** Corners, measured the way Chrome does: from the frame its process starts at. */
    const quad = (e: El) => {
      const [dx, dy] = e.page.offset(e.page.localRoot), [x, y, w, d] = e.box;
      const a = x + dx, b = y + dy;
      return [a, b, a + w, b, a + w, b + d, a, b + d];
    };
    switch (method) {
      case "Page.getFrameTree": {
        const tree = (f: FakePage): object => ({
          frame: { id: f.id, loaderId: f.loaderId, url: f.url, parentId: f.parent?.id,
            securityOrigin: f.url.startsWith("http") ? new URL(f.url).origin : "://" }, // made from the address, not the document
          childFrames: f.frames.filter((c) => c.session === session).map(tree),
        });
        if (!mine.length) throw new Error("Session gone");
        return { frameTree: tree(mine[0]) };
      }
      case "Page.navigate":
        if (p.url.includes("unreachable")) return { errorText: "net::ERR_NAME_NOT_RESOLVED" };
        if (p.url.endsWith(".pdf")) { this.download(p.url, tab); return { errorText: "net::ERR_ABORTED", isDownload: true }; }
        tab.page.load(p.url);
        return {};
      case "Page.setDownloadBehavior": throw new Error('{"code":-32000,"message":"Cannot not access browser-level commands"}');
      case "Page.createIsolatedWorld": pageOf(p.frameId); return { executionContextId: p.frameId };
      case "Runtime.evaluate": return { result: { value: await this.evaluate(pageOf(p.contextId), p.expression) } };
      case "DOM.resolveNode": elOf(p.backendNodeId); return { object: { objectId: p.backendNodeId } };
      case "Runtime.callFunctionOn": {
        const el = elOf(p.objectId);
        const value = this.evaluate(el.page, p.functionDeclaration).apply(el, (p.arguments ?? []).map((a: { value: unknown }) => a.value));
        return { result: p.returnByValue ? { value: JSON.parse(JSON.stringify(value ?? null)) } : { objectId: value?.node } };
      }
      case "DOM.focus": {
        const el = elOf(p.backendNodeId);
        el.page.active = el;
        for (let f = el.page; f.parent; f = f.parent) f.parent.active = f.owner;
        return {};
      }
      case "DOM.getContentQuads": { const e = elOf(p.backendNodeId ?? p.objectId); return { quads: e.box[2] ? [quad(e)] : [] }; }
      case "DOM.getBoxModel": { const e = elOf(p.backendNodeId); return { model: { content: quad(e), width: e.box[2], height: e.box[3] } }; }
      case "DOM.getFrameOwner": return { backendNodeId: pages.find((f) => f.id === p.frameId)!.owner!.node };
      case "Accessibility.getFullAXTree": {
        const nodes: object[] = [];
        const add = (e: El, parentId?: string) => {
          nodes.push(this.ax(e, parentId));
          if (["Date", "DateTime", "InputTime"].includes(e.role)) {
            nodes.push({ nodeId: `${e.node}d`, parentId: String(e.node), backendDOMNodeId: 1e6 + e.node, role: { value: "spinbutton" }, name: { value: "Day Day" }, value: { value: "0" } });
          } else if (e.localName !== "select" || e.multiple) for (const c of e.children) add(c, String(e.node));
          else {
            nodes.push({ nodeId: `${e.node}p`, parentId: String(e.node), role: { value: "MenuListPopup" }, childIds: e.options.map((o) => String(o.node)) });
            for (const o of e.options) nodes.push({ ...this.ax(o, `${e.node}p`), childIds: [] });
          }
        };
        add((p.frameId ? pageOf(p.frameId) : tab.page).root);
        return { nodes };
      }
      case "Accessibility.getPartialAXTree": return { nodes: [this.ax(elOf(p.backendNodeId))] };
      case "Input.dispatchMouseEvent": {
        if (p.type !== "mouseReleased") return {};
        // Like the real thing, a click goes to whatever is drawn there.
        let page = tab.page;
        for (;;) {
          const [x, y] = page.offset();
          const hit: El | null = page.document.elementFromPoint(p.x - x, p.y - y);
          const inner = page.frames.find((f) => f.owner === hit);
          if (!inner) { this.press(hit); return {}; }
          page = inner;
        }
      }
      case "Input.insertText":
      case "Input.dispatchKeyEvent": {
        let page = tab.page;
        for (let f; (f = page.frames.find((x) => x.owner === page.active)); ) page = f;
        const el = page.active;
        if (!el) return {};
        if (method === "Input.insertText") { el.value = p.text; (el.props.oninput as Handler)?.(el, page); }
        else if (p.key === "Backspace" && p.type !== "keyUp") el.value = "";
        else if (p.key === "Enter" && p.type === "keyDown" && el.form) this.submit(el.form);
        else if (p.commands) (el.props.onkeydown as Handler)?.(el, page);
        return {};
      }
      default: return {};
    }
  }

  private ax(e: El, parentId?: string) {
    const on = (name: string, value: unknown) => ({ name, value: { value } });
    return {
      nodeId: String(e.node), parentId, backendDOMNodeId: e.node, childIds: e.role === "combobox" ? [`${e.node}p`] : ["Date", "DateTime", "InputTime"].includes(e.role) ? [`${e.node}d`] : e.children.map((c) => String(c.node)),
      role: { value: e.role }, name: { value: e.name },
      value: { value: e.type === "file" ? "No file chosen" : e.role === "listbox" ? "" : e.localName === "select" ? e.options.find((o) => o.selected)?.textContent ?? "" : e.type === "password" ? "•".repeat(e.value.length) : e.value },
      properties: [...(e.type === "checkbox" ? [on("checked", String(e.checked))] : []), ...(e.matches() ? [on("disabled", true)] : []),
        ...(e.role === "combobox" ? [on("expanded", false)] : []), ...(e.role === "option" ? [on("selected", e.selected)] : [])],
    };
  }

  /** The agent's end, straight to the extension: the socket and host have tests of their own. */
  bridge(): Bridge {
    let n = this.nextId * 1000;
    return {
      send: <T>(action: string, params: object = {}) => new Promise<T>((resolve, reject) => {
        const id = ++n;
        this.replies.set(id, (r) => { const e = errorOf(r); if (e) reject(e); else resolve(r.result as T); });
        void this.toExtension(JSON.parse(JSON.stringify({ id: String(id), action, params })));
      }),
      close: () => void this.toExtension({ action: "release" }),
    };
  }
}
