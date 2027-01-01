import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { connectBridge, SiteNotApproved, type Bridge } from "@/server/browser/bridge";
import { EXTENSION_DIR, extensionId, installHost } from "@/server/browser/setup";

/**
 * The extension, the native host and the socket together, in the installed
 * Google Chrome with a throwaway profile. Opens a Chrome window for a few
 * seconds; the real profile is not touched.
 *
 *   npm run browser:test:chrome
 */
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${!ok && detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const caught = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);

const FORM = `<title>Form</title><h1>Booking</h1>
  <input id=n aria-label="Your name" value="old"> <input type=password aria-label="Secret">
  <button id=go onclick="document.title='clicked';out.textContent='Hello '+n.value">Say hello</button>
  <form action="/sent"><input name=q aria-label="Search"></form>
  <button onclick="out.textContent=confirm('Really?')?'yes':'no'">Confirm</button>
  <div style="position:relative;width:200px;height:40px"><button style="width:100%;height:100%" onclick="out.textContent='under'">Covered</button>
    <div style="position:absolute;inset:0" onclick="out.textContent='stolen'"></div></div>
  <button id=swap>Harmless</button>
  <label><input type=checkbox style="opacity:0">Agree</label>
  <a href="/popup" target=_blank>New tab</a>
  <div style="height:3000px"></div><button onclick="out.textContent='far'">Far down</button><p id=out>nothing yet</p>`;
const server = createServer((req, res) => {
  const other = `http://127.0.0.1:${(server.address() as AddressInfo).port}/secret`;
  if (req.url === "/away") return void res.writeHead(302, { location: other }).end();
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(req.url === "/form" ? FORM
    : req.url === "/long" ? Array.from({ length: 2000 }, (_, i) => `<p>Row ${i}</p>`).join("")
    : req.url === "/secret" ? "<h1>Private page</h1>"
    : `<h1>At ${req.url}</h1>`);
});
await new Promise<void>((r) => server.listen(0, () => r()));
const port = (server.address() as AddressInfo).port;
const base = `http://localhost:${port}`;
const sites = [`localhost:${port}`];

const home = mkdtempSync(join(tmpdir(), "lg-"));
const profile = join(home, "chrome");
process.env.HOME = home;
installHost(profile, home);

// Chrome ignores --load-extension since version 137; the pipe is the way left.
const chrome = spawn(CHROME, [
  `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain",
  "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "about:blank",
], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
const toChrome = chrome.stdio[3] as Writable, fromChrome = chrome.stdio[4] as Readable;
let nextId = 0, buffer = "";
const pending = new Map<number, (r: { result?: any; error?: { message: string } }) => void>();
fromChrome.setEncoding("utf8");
fromChrome.on("data", (chunk: string) => {
  const parts = (buffer += chunk).split("\0");
  buffer = parts.pop()!;
  for (const p of parts) { const m = JSON.parse(p); pending.get(m.id)?.(m); pending.delete(m.id); }
});
const devtools = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, (r) => (r.error ? reject(new Error(r.error.message)) : resolve(r.result)));
  toChrome.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
});

let bridge: Bridge | undefined;
try {
  const { id } = await devtools("Extensions.loadUnpacked", { path: EXTENSION_DIR });
  check("Chrome gives the extension the id the host allows", id === extensionId(), id);

  for (let i = 0; i < 40 && !bridge; i++) bridge = await connectBridge(20_000).catch(() => wait(250).then(() => undefined));
  if (!bridge) throw new Error("the extension never connected to the native host");
  check("extension connects through the native host", true);
  const b = bridge;

  type Read = { text: string; url: string; nextOffset: number | null };
  const on = <T>(action: string, params: object) => b.send<T>(action, { tabId, sites, ...params });
  const read = (offset = 0) => on<Read>("read", { offset });
  const refOf = (text: string, label: string) => Number(text.split("\n").find((l) => l.includes(`"${label}"`))?.match(/\[(\d+)\]$/)?.[1]);
  const click = async (label: string) => {
    const ref = refOf((await read()).text, label);
    return on<{ dialogs: string[]; url: string }>("click", { ref, expect: await on("describe", { ref }) });
  };
  const type = async (label: string, text: string, submit = false) => {
    const ref = refOf((await read()).text, label);
    return on<{ url: string }>("type", { ref, text, submit, expect: await on("describe", { ref }) });
  };

  let tabId = 0;
  check("an unapproved site is not opened", (await caught(b.send("open", { url: `${base}/form`, sites: [] }))) instanceof SiteNotApproved
    && (await b.send<unknown[]>("tabs")).length === 0);
  ({ tabId } = await b.send<{ tabId: number }>("open", { url: `${base}/form`, sites }));
  const page = (await read()).text;
  console.log(page.replace(/^/gm, "      "));
  check("the page reads as an outline", page.includes('heading "Booking"') && refOf(page, "Say hello") > 0);

  await type("Your name", "Priya 😀");
  await click("Say hello");
  check("typing replaces the field and a click lands", (await read()).text.includes("Hello Priya 😀"));
  check("a password field is refused", /for the user/.test((await caught(type("Secret", "x")))?.message ?? ""));
  const dialog = await click("Confirm");
  check("a confirm box is dismissed and reported", dialog.dialogs.join() === "confirm: Really?" && (await read()).text.includes("no"));
  check("a covered button is not clicked", /covers/.test((await caught(click("Covered")))?.message ?? "") && !(await read()).text.includes("stolen"));
  await click("Agree");
  check("a checkbox hidden under its label works", /checkbox "Agree" checked/.test((await read()).text));
  await click("Far down");
  check("it scrolls to what it clicks", (await read()).text.includes("far"));

  {
    const ref = refOf((await read()).text, "Harmless");
    const expect = { ...(await on<object>("describe", { ref })), name: "Something else" };
    check("an element that changed since approval is not clicked", /changed/.test((await caught(on("click", { ref, expect })))?.message ?? ""));
    await on("navigate", { url: `${base}/two` });
    check("an old element number is refused on a new page", /Read the page again/.test((await caught(on("describe", { ref })))?.message ?? ""));
  }

  await on("navigate", { url: `${base}/form` });
  check("Enter submits the form", (await type("Search", "hvac", true)).url === `${base}/sent?q=hvac`);

  await on("navigate", { url: `${base}/away` });
  const away = await caught(read());
  check("a redirect to another site cannot be read", away instanceof SiteNotApproved && away.site === `127.0.0.1:${port}`);

  await on("navigate", { url: `${base}/long` });
  let all = "", at: number | null = 0;
  while (at !== null) { const r: Read = await read(at); all += r.text; at = r.nextOffset; }
  check("a long page reads in parts, with nothing lost", all.includes("Row 0") && all.includes("Row 1999") && all.split("\n").filter((l) => /Row \d+/.test(l)).length === 2000);

  await on("navigate", { url: `${base}/form` });
  await click("New tab");
  const tabs = await b.send<{ tabId: number; url: string }[]>("tabs");
  check("a tab its page opens belongs to it", tabs.length === 2 && tabs.some((t) => t.url.endsWith("/popup")), JSON.stringify(tabs));

  // The tab Chrome started with stands in for the user's own.
  const { targetInfos } = await devtools("Target.getTargets");
  const worker = targetInfos.find((t: any) => t.type === "service_worker" && t.url.includes(extensionId()));
  const { sessionId } = await devtools("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
  const { result } = await devtools("Runtime.evaluate", {
    expression: "chrome.tabs.query({}).then((t) => t.map((x) => x.id))", awaitPromise: true, returnByValue: true,
  }, sessionId);
  const others = (result.value as number[]).filter((t) => !tabs.some((x) => x.tabId === t));
  const refused = await Promise.all(others.map(async (t) => /does not belong/.test((await caught(on("read", { tabId: t })))?.message ?? "")));
  check("the user's own tab is out of reach", others.length > 0 && refused.every(Boolean), String(others));

  b.close();
  await wait(500);
  bridge = await connectBridge(20_000);
  check("a second run connects and keeps the tabs", (await bridge.send<unknown[]>("tabs")).length === 2);
  check("but must read before acting", /Read the page again/.test((await caught(bridge.send("describe", { tabId, ref: 1, sites })))?.message ?? ""));
} catch (err) {
  check("the run finished", false, err instanceof Error ? err.stack : String(err));
} finally {
  bridge?.close();
  server.close();
  const gone = new Promise((r) => chrome.on("exit", r));
  chrome.kill();
  await gone;
  await wait(500);
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failures ? `\n✗ ${failures} failed` : "\n✓ all passed");
process.exit(failures ? 1 : 0);
