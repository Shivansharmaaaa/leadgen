import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { connectBridge, SiteNotApproved, type Bridge } from "@/server/browser/bridge";
import { EXTENSION_DIR, extensionId, installHost } from "@/server/browser/setup";
import { run } from "./browser-tasks";

/**
 * The extension, the native host and the socket together, in the installed
 * Google Chrome with a throwaway profile. Opens a Chrome window for a few
 * seconds; the real profile is not touched.
 *
 *   npm run browser:test:chrome
 *
 * Cases marked [never run] were written on a Mac without Chrome, together with
 * a rewrite of most of the extension on 1 January 2027. None of this file has
 * run since then. Take the mark off once a case has passed in a real Chrome.
 */
const NEW = "[never run] ";
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(CHROME)) {
  console.error(`Google Chrome is not at ${CHROME}. Nothing was tested. Set CHROME_PATH if it is elsewhere.`);
  process.exit(1);
}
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
  <select aria-label="Country" onchange="out.textContent='Chose '+this.value"><option>Ireland<option value=uk>United Kingdom<option disabled>Atlantis</select>
  <select aria-label="Expiry month"><option>01<option>02</select>
  <input type=date aria-label="Visit date"> <input aria-label="Card number" value="4242424242424242">
  <input type=file aria-label="Photo"> <button onclick="document.querySelector('[type=file]').click();out.textContent='asked'">Add photo</button>
  <button onclick="out.textContent='working';setTimeout(()=>fetch('/slow').then(r=>r.text()).then(t=>out.textContent=t),100)">Slow search</button>
  <a href="/file">Brochure</a> <input type=checkbox id=news onchange="out.textContent='subscribed'" style="appearance:none;position:absolute;width:0;height:0;margin:0;border:0"><label for=news>Newsletter</label>
  <button id=swap>Harmless</button>
  <label><input type=checkbox style="opacity:0">Agree</label>
  <a href="/popup" target=_blank>New tab</a>
  <div style="height:3000px"></div><button onclick="out.textContent='far'">Far down</button><p id=out>nothing yet</p>`;
/** Frames: ours, another site's with one of ours inside it, and one too small to matter. */
const OUTER = (other: string) => `<title>Outer</title><h1>Salon</h1><div style="height:900px">Tall</div>
  <iframe title=own src="/widget" style="border:7px solid;padding:11px;width:400px;height:300px"></iframe>
  <iframe title=pay src="${other}/nest" style="border:9px solid;padding:5px;width:500px;height:500px"></iframe>
  <iframe src="${other}/tiny" width=1 height=1></iframe>`;
const WIDGET = `<h1>Times</h1><div style="height:600px">Tall</div><select aria-label="Time"><option>9:00<option>10:00</select>
  <input aria-label="Note"><button onclick="out.textContent='Held '+document.querySelector('select').value+' '+document.querySelector('input').value">Hold</button><p id=out></p>`;
const server = createServer((req, res) => {
  const other = `http://127.0.0.1:${(server.address() as AddressInfo).port}/secret`;
  if (req.url === "/away") return void res.writeHead(302, { location: other }).end();
  if (req.url === "/slow") return void setTimeout(() => res.end("42 results"), 1500);
  if (req.url === "/file") return void res.writeHead(200, { "content-disposition": "attachment; filename=leadgen-test-download.txt", "content-type": "application/octet-stream" }).end("x");
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (req.url === "/outer") return void res.end(OUTER(new URL(other).origin));
  if (req.url === "/widget") return void res.end(WIDGET);
  if (req.url === "/nest") return void res.end(`<h1>Nest</h1><div style="height:200px"></div><iframe src="http://localhost:${new URL(other).port}/widget" style="border:3px solid;width:400px;height:250px"></iframe>${WIDGET}`);
  res.end(req.url === "/form" ? FORM
    : req.url === "/long" ? Array.from({ length: 2000 }, (_, i) => `<p>Row ${i}</p>`).join("")
    : req.url === "/secret" ? "<h1>Private page</h1>"
    : `<h1>At ${req.url}</h1>`);
});
await new Promise<void>((r) => server.listen(0, () => r()));
const port = (server.address() as AddressInfo).port;
const base = `http://localhost:${port}`;
const sites = [`localhost:${port}`];

const realHome = homedir();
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

  type Read = { text: string; url: string; parts: number; matches?: number; frames: { frame: number; site: string }[] };
  const on = <T>(action: string, params: object) => b.send<T>(action, { tabId, sites, ...params });
  const read = (part = 1, more = {}) => on<Read>("read", { part, ...more });
  const refOf = (text: string, label: string) => Number(text.split("\n").find((l) => l.includes(`"${label}"`))?.match(/\[(\d+)\]$/)?.[1]);
  type Moved = { dialogs: string[]; url: string; opened: number[]; fieldNow?: string };
  const act = async (action: string, label: string, more: object = {}, where: object = {}) => {
    const ref = refOf((await read(1, where)).text, label);
    return on<Moved>(action, { ref, expect: await on("describe", { ref, ...where }), ...more, ...where });
  };
  const click = (label: string, where?: object) => act("click", label, {}, where);
  const type = (label: string, text: string, submit = false, where?: object) => act("type", label, { text, submit }, where);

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
  const message = async (p: Promise<unknown>) => (await caught(p))?.message ?? "";
  const listed = (await read()).text.split("\n").find((l) => l.includes('"Country"')) ?? "";
  check(`${NEW}a dropdown is one line with its options`, /combobox "Country" value="Ireland" options: Ireland \| United Kingdom \| Atlantis \[\d+\]$/.test(listed), listed);
  await act("select", "Country", { index: 1, label: "United Kingdom" });
  check(`${NEW}choosing from it tells the page`, (await read()).text.includes("Chose uk"));
  check(`${NEW}a card's expiry list is refused`, /for the user/.test(await message(act("select", "Expiry month", { index: 1, label: "02" }))));
  check(`${NEW}clicking a dropdown is refused`, /select_option/.test(await message(click("Country"))));
  await type("Visit date", "2027-02-03");
  check(`${NEW}a date field takes a date`, /"Visit date".*2027/.test((await read()).text), (await read()).text.split("\n").find((l) => l.includes("Visit date")));
  check(`${NEW}a card number on the page is not read out`, !(await read()).text.includes("42424242"));
  check(`${NEW}a file field is not clicked`, /not supported/.test(await message(click("Photo"))));
  const picker = await click("Add photo");
  check(`${NEW}a file picker a page opens stays closed`, picker.dialogs.some((d) => d.startsWith("file picker")) && (await read()).text.includes("asked"), picker.dialogs.join());
  await click("Slow search");
  check(`${NEW}a click waits for the answer to a request`, (await read()).text.includes("42 results"));
  check(`${NEW}finding text gives a line with a number`, refOf((await on<Read>("find", { text: "far DOWN" })).text, "Far down") > 0);
  check(`${NEW}waiting for a text works`, (await on<{ found: boolean }>("wait", { text: "42 RESULTS" })).found);
  await click("Newsletter");
  check(`${NEW}a checkbox with no size is clicked through its label`, (await read()).text.includes("subscribed"));
  check(`${NEW}a download is refused`, /file to download/.test(await message(on("navigate", { url: `${base}/file` }))) && !existsSync(join(realHome, "Downloads/leadgen-test-download.txt")));
  let scrolls = 0;
  while (scrolls < 30 && (await on<{ scrolled: boolean }>("scroll", { direction: "down" })).scrolled) scrolls++;
  check(`${NEW}scrolling moves, and says when it is at the end`, scrolls > 0 && scrolls < 30, String(scrolls));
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
  let all = "";
  for (let part = 1, parts = 1; part <= parts; part++) { const r = await read(part); all += `${r.text}\n`; parts = r.parts; }
  check("a long page reads in parts, with nothing lost", all.includes("Row 0") && all.includes("Row 1999") && all.split("\n").filter((l) => /Row \d+/.test(l)).length === 2000);

  await on("navigate", { url: `${base}/form` });
  await click("New tab");
  const tabs = await b.send<{ tabId: number; url: string }[]>("tabs");
  check("a tab its page opens belongs to it", tabs.length === 2 && tabs.some((t) => t.url.endsWith("/popup")), JSON.stringify(tabs));

  {
    await on("navigate", { url: `${base}/outer` });
    const there = `127.0.0.1:${port}`;
    const both = { sites: [...sites, there] };
    const { frames, text } = await read();
    check(`${NEW}frames are listed by their real site, the tiny one left out`, frames.map((f) => f.site).sort().join() === [there, sites[0], sites[0]].sort().join() && !text.includes("Hold"), JSON.stringify(frames));
    const pay = frames.find((f) => f.site === there)?.frame;
    const no = await caught(read(1, { frame: pay }));
    check(`${NEW}a frame needs its own site approved`, no instanceof SiteNotApproved && no.site === there && no.embeddedIn === sites[0], String(no));
    for (const f of frames) {
      const where = { frame: f.frame, ...both };
      const ran = await caught((async () => {
        await act("select", "Time", { index: 1, label: "10:00" }, where);
        await type("Note", "framed", false, where);
        await click("Hold", where);
      })());
      const after = await read(1, where).then((r) => r.text, String);
      check(`${NEW}choosing, typing and clicking land in frame ${f.frame} (${f.site})`, !ran && after.includes("Held 10:00 framed"), `${ran?.message ?? ""} ${after}`);
    }
  }
  await on("navigate", { url: `${base}/form` });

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

  const real = bridge;
  const r = await run(`Say hello as Priya from the United Kingdom on ${base}/form`, { bridge: () => real }, [
    [{ name: "open_tab", input: { url: `${base}/form` } }, { name: "read_page", input: { tabId: 1, part: 1, frame: 0 } }],
    ({ ref }) => [
      { name: "type_text", input: { tabId: 1, ref: ref('"Your name"'), text: "Priya", submit: false } },
      { name: "select_option", input: { tabId: 1, ref: ref('"Country"'), option: "united" } },
      { name: "click", input: { tabId: 1, ref: ref('"Say hello"') } },
    ],
    [{ name: "read_page", input: { tabId: 1, part: 1, frame: 0 } }],
    ({ page }) => [{ name: "finish", input: { success: true, answer: /Hello \w+/.exec(page)?.[0] ?? "nothing" } }],
  ]);
  check(`${NEW}a whole task runs, with a scripted model`, r.done && r.answer === "Hello Priya" && r.asked.length === 4, `${r.answer} ${r.asked.join(" / ")} ${JSON.stringify(r.results)}`);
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
