import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { BrowserStopped, connectBridge, SiteNotApproved, TabGone, type Bridge } from "@/server/browser/bridge";
import { EXTENSION_DIR, extensionId, installHost } from "@/server/browser/setup";
import { run } from "./browser-tasks";

/**
 * The extension, the native host and the socket together, in the installed
 * Google Chrome with a throwaway profile. The real profile is not touched. No
 * window is shown, unless SHOW_BROWSER=1 is set to watch it.
 *
 *   npm run browser:test:chrome
 *
 * Last passed in Chrome for Testing on 1 January 2027, without a window. Not yet
 * in the installed Google Chrome. For another build, set CHROME_PATH to its program.
 */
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
  <input type=date aria-label="Visit date"> <input type=time aria-label="Visit time"> <input type=datetime-local aria-label="Visit moment">
  <input type=month aria-label="Visit month"> <input type=week aria-label="Visit week"> <input type=color aria-label="Van colour"> <input type=range aria-label="Budget"> <input type=number aria-label="Rooms">
  <input aria-label="Card number" value="4242424242424242">
  <input type=file aria-label="Photo"> <button onclick="document.querySelector('[type=file]').click();out.textContent='asked'">Add photo</button>
  <button onclick="out.textContent='working';setTimeout(()=>fetch('/slow').then(r=>r.text()).then(t=>out.textContent=t),100)">Slow search</button>
  <a href="/file" download>Save link</a> <a href="/file?tab" target=_blank>Save in new tab</a> <a href="/big" download>Save big file</a>
  <button onclick="const a=document.createElement('a');a.href=window.URL.createObjectURL(new Blob(['x']));a.download='made-up.txt';a.click()">Save made-up file</button> <input type=checkbox id=news onchange="out.textContent='subscribed'" style="appearance:none;position:absolute;width:0;height:0;margin:0;border:0"><label for=news>Newsletter</label>
  <button id=swap>Harmless</button>
  <label><input type=checkbox style="opacity:0">Agree</label>
  <a href="/popup" target=_blank>New tab</a>
  <div style="height:3000px"></div><button onclick="out.textContent='far'">Far down</button><p id=out>nothing yet</p>`;
/** What real pages do that a plain form does not. */
const MORE = `<title>More</title><style>html{scroll-behavior:smooth}</style><h1>More</h1>
  <div id=host></div><script>host.attachShadow({mode:'open'}).innerHTML='<button onclick="document.getElementById(\\'out\\').textContent=\\'shadow\\'">In shadow</button>'</script>
  <div contenteditable role=textbox aria-label="Message">old words</div> <textarea aria-label="Notes">old notes</textarea> <input aria-label="Clear me" value="old">
  <select multiple size=3 aria-label="Extras"><option selected>Gutters<option>Drains<option>Roofs</select>
  <button aria-expanded=false onclick="this.ariaExpanded='true'">Menu</button> <button disabled>Not yet</button>
  <div role=combobox aria-label="City" aria-expanded=false tabindex=0 onclick="this.ariaExpanded='true';list.hidden=false">Pick</div>
  <ul id=list role=listbox hidden><li role=option onclick="out.textContent='city Leeds'">Leeds</li></ul>
  <a href="#" onclick="out.textContent='hash';return false">Hash link</a>
  <input aria-label="Jumpy" onkeydown="document.querySelector('textarea').focus()">
  <input aria-label="Phone" oninput="this.value='('+this.value.slice(0,3)+') '+this.value.slice(3)">
  <form><input name=getAttribute><input name=action aria-label="Clobbered"><button type=button onclick="out.textContent='clobbered'">In odd form</button></form>
  <button onclick="window.open('/popup','x','popup,width=300,height=300')">Small window</button>
  <button onclick="onbeforeunload=e=>e.preventDefault()">Keep me here</button>
  <div style="height:2500px"></div><button onclick="out.textContent='bottom'">Bottom</button>
  <iframe srcdoc="<button onclick=&quot;this.textContent='Pressed'&quot;>Srcdoc</button>" width=200 height=80></iframe>
  <iframe sandbox="allow-scripts" srcdoc="<button>Sandboxed</button>" width=200 height=80></iframe><p id=out></p>`;
/** An app whose page stays still while a panel in it scrolls. */
const PANEL = `<style>body{margin:0;overflow:hidden}</style><div style="height:100vh;overflow:auto"><div style="height:4000px">Panel</div></div>`;
/** A visit booked over several pages: a banner, a form that arrives late, a frame, a receipt in a new tab. */
const BOOK = (other: string) => `<title>Book</title><h1>Book a visit</h1><div id=form>Loading the form</div><p id=out></p>
  <div id=banner style="position:fixed;inset:0;background:#fffc">We value your privacy <button onclick="banner.remove()">Reject all</button></div>
  <script>fetch('/slow').then(()=>{form.innerHTML='<form action="/booked"><label>Your name <input name=who></label> <label>Service <select name=service><option>Choose...<option>Boiler repair<option>Blocked drain</select></label> <label>Day <input type=date name=day></label> <button>Request a visit</button></form><iframe src="${other}/widget" width=500 height=300></iframe>'})</script>`;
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
  if (req.url === "/big") {
    res.writeHead(200, { "content-disposition": "attachment; filename=big.bin", "content-type": "application/octet-stream" });
    const more = setInterval(() => res.write("x".repeat(1000)), 50);
    return void res.on("close", () => clearInterval(more));
  }
  if (req.url?.startsWith("/file")) return void res.writeHead(200, { "content-disposition": "attachment; filename=leadgen-test-download.txt", "content-type": "application/octet-stream" }).end("x");
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (req.url === "/more") return void res.end(MORE);
  if (req.url === "/panel") return void res.end(PANEL);
  if (req.url === "/start") return void res.end(`<title>Bright Plumbing</title><h1>Bright Plumbing</h1><nav><a href="/book">Book a visit</a></nav>`);
  if (req.url === "/book") return void res.end(BOOK(new URL(other).origin));
  if (req.url?.startsWith("/booked")) {
    const q = new URL(req.url, "http://x").searchParams;
    return void res.end(`<h1>Thank you, ${q.get("who")}</h1><p>${q.get("service")} on ${q.get("day")}</p><button onclick="window.open('/receipt')">Receipt</button>`);
  }
  if (req.url === "/receipt") return void res.end("<h1>Receipt PL-77</h1>");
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

const home = mkdtempSync(join(tmpdir(), "lg-"));
const profile = join(home, "chrome");
process.env.HOME = home;
installHost(profile, home);
// Files the test makes a page save must not end up with the user's own.
const downloads = join(home, "downloads");
mkdirSync(downloads);
mkdirSync(join(profile, "Default"), { recursive: true });
writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false }, savefile: { default_directory: downloads } }));

// Chrome ignores --load-extension since version 137; the pipe is the way left.
const chrome = spawn(CHROME, [
  `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain",
  "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", ...(process.env.SHOW_BROWSER === "1" ? [] : ["--headless=new"]), "about:blank",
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
  check(`a dropdown is one line with its options`, /combobox "Country" value="Ireland" options: Ireland \| United Kingdom \| Atlantis \(disabled\) \[\d+\]$/.test(listed), listed);
  await act("select", "Country", { index: 1, label: "United Kingdom" });
  check(`choosing from it tells the page`, (await read()).text.includes("Chose uk"));
  check(`a card's expiry list is refused`, /for the user/.test(await message(act("select", "Expiry month", { index: 1, label: "02" }))));
  check(`clicking a dropdown is refused`, /select_option/.test(await message(click("Country"))));
  for (const [label, value] of [["Visit date", "2027-02-03"], ["Visit time", "14:30"], ["Visit moment", "2027-02-03T14:30"], ["Visit month", "2027-02"], ["Visit week", "2027-W05"], ["Van colour", "#ff0000"], ["Budget", "70"], ["Rooms", "3"]]) {
    const failed = await caught(type(label, value));
    const line = (await read()).text.split("\n").find((l) => l.includes(`"${label}"`)) ?? "";
    check(`"${label}" takes ${value}, and shows it`, !failed && /\[\d+\]$/.test(line) && line.includes("value="), `${failed?.message ?? ""} ${line}`);
  }
  check(`a card number on the page is not read out`, !(await read()).text.includes("42424242"));
  check(`a file field is not clicked`, /not supported/.test(await message(click("Photo"))));
  const picker = await click("Add photo");
  check(`a file picker a page opens stays closed`, picker.dialogs.some((d) => d.startsWith("file picker")) && (await read()).text.includes("asked"), picker.dialogs.join());
  await click("Slow search");
  check(`a click waits for the answer to a request`, (await read()).text.includes("42 results"));
  check(`finding text gives a line with a number`, refOf((await on<Read>("find", { text: "far DOWN" })).text, "Far down") > 0);
  check(`waiting for a text works`, (await on<{ found: boolean }>("wait", { text: "42 RESULTS" })).found);
  await click("Newsletter");
  check(`a checkbox with no size is clicked through its label`, (await read()).text.includes("subscribed"));
  const saved = async () => { await wait(1000); return readdirSync(downloads).join(); };
  check(`an address that is a file is refused, and no file is left`, /file to download/.test(await message(on("navigate", { url: `${base}/file` }))) && await saved() === "", await saved());
  for (const label of ["Save link", "Save made-up file", "Save in new tab", "Save big file"]) {
    const r = await click(label).catch((e: Error) => ({ dialogs: [e.message], opened: [] })), left = await saved();
    check(`"${label}" leaves no file, and says so`, left === "" && r.opened.length === 0 && r.dialogs.some((d) => d.startsWith("download")), `${JSON.stringify(r)} ${left}`);
  }
  {
    // Someone else's download, at the same time, must survive. The bridge's own tab list leaves that tab out.
    const { targetId } = await devtools("Target.createTarget", { url: "about:blank", background: true });
    const { sessionId } = await devtools("Target.attachToTarget", { targetId, flatten: true });
    await devtools("Page.navigate", { url: `${base}/file?theirs` }, sessionId).catch(() => {});
    await click("Save link");
    check(`the user's own download is left alone`, await saved() === "leadgen-test-download.txt", await saved());
    for (const f of readdirSync(downloads)) rmSync(join(downloads, f));
    await devtools("Target.closeTarget", { targetId });
  }
  check(`a tab that was only a file does not stay open`, (await b.send<unknown[]>("tabs")).length === 1);
  let scrolls = 0;
  while (scrolls < 30 && (await on<{ scrolled: boolean }>("scroll", { direction: "down" })).scrolled) scrolls++;
  check(`scrolling moves, and says when it is at the end`, scrolls > 0 && scrolls < 30, String(scrolls));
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
    check(`frames are listed by their real site, the tiny one left out`, frames.map((f) => f.site).sort().join() === [there, sites[0], sites[0]].sort().join() && !text.includes("Hold"), JSON.stringify(frames));
    const pay = frames.find((f) => f.site === there)?.frame;
    const no = await caught(read(1, { frame: pay }));
    check(`a frame needs its own site approved`, no instanceof SiteNotApproved && no.site === there && no.embeddedIn === sites[0], String(no));
    for (const f of frames) {
      const where = { frame: f.frame, ...both };
      const ran = await caught((async () => {
        await act("select", "Time", { index: 1, label: "10:00" }, where);
        await type("Note", "framed", false, where);
        await click("Hold", where);
      })());
      const after = await read(1, where).then((r) => r.text, String);
      check(`choosing, typing and clicking land in frame ${f.frame} (${f.site})`, !ran && after.includes("Held 10:00 framed"), `${ran?.message ?? ""} ${after}`);
    }
  }
  await on("navigate", { url: `${base}/form` });

  {
    await on("navigate", { url: `${base}/more` });
    const says = async (text: string) => (await read()).text.includes(text);
    const more = (await read()).text;
    console.log(more.replace(/^/gm, "      "));
    check(`an opened or closed menu shows as one`, /button "Menu" collapsed/.test(more));
    await click("In shadow");
    check(`a button in a shadow tree is clicked`, await says("shadow"));
    await type("Message", "new words\nand more");
    check(`rich text is replaced`, await says("new words") && !await says("old words"), (await read()).text);
    await type("Notes", "line one\nline two");
    check(`a text area is replaced`, await says("line one line two") && !await says("old notes"));
    await type("Clear me", "");
    check(`a field can be emptied`, /"Clear me" \[/.test((await read()).text));
    await act("select", "Extras", { index: 2, label: "Roofs" });
    const afterwards = (await read()).text;
    const extras = (await on<{ options: unknown[]; multiple: boolean }>("describe", { ref: refOf((await read()).text, "Extras") }));
    check(`a list that is always open can be chosen from`, extras.multiple && extras.options.length === 3 && ["Gutters", "Roofs"].every((o) => new RegExp(`"${o}" selected`).test(afterwards)) && !/"Drains" selected/.test(afterwards), afterwards);
    check(`an option in it is not clicked`, /select_option/.test(await message(click("Drains"))));
    check(`a disabled button is refused`, /disabled/.test(await message(click("Not yet"))));
    await click("City");
    await click("Leeds");
    check(`a made-up dropdown works by clicking`, await says("city Leeds"));
    await click("Hash link");
    check(`a link to nowhere is clicked`, await says("hash"));
    check(`nothing is typed when the page moves the cursor`, /moved the cursor/.test(await message(type("Jumpy", "x"))) && await says("line one line two"));
    const phone = await type("Phone", "4155550100");
    check(`a reformatted value is reported`, phone.fieldNow === "(415) 5550100", phone.fieldNow);
    await click("In odd form");
    check(`a form with misleading field names works`, await says("clobbered"));
    await click("Bottom");
    check(`smooth scrolling does not make a click miss`, await says("bottom"));
    const framed = (await read()).frames;
    check(`a frame written by the page has its site, a sandboxed one is left out`, framed.length === 1 && framed[0].site === sites[0], JSON.stringify(framed));
    await click("Srcdoc", { frame: framed[0]?.frame });
    check(`and it can be used`, (await read(1, { frame: framed[0]?.frame })).text.includes("Pressed"));
    const small = await click("Small window");
    check(`a small window it opens belongs to it`, small.opened.length === 1 && (await on<Read>("read", { tabId: small.opened[0] })).url === `${base}/popup`, JSON.stringify(small));
    const targets = (await devtools("Target.getTargets")).targetInfos.filter((t: any) => t.type === "page" && t.url.endsWith("/popup"));
    for (const t of targets) await devtools("Target.closeTarget", { targetId: t.targetId });
    await wait(300);
    check(`a tab the user closes is reported as closed`, (await caught(on("read", { tabId: small.opened[0] }))) instanceof TabGone);
    await click("Keep me here");
    const kept = await message(on("navigate", { url: `${base}/two` }));
    check(`a page that asks to keep the user is not left`, /keep you there/.test(kept) && (await read()).url === `${base}/more`, kept);
    await on("open", { url: `${base}/panel` }).then((r: any) => { tabId = r.tabId; });
    check(`a scrolling panel scrolls`, (await on<{ scrolled: boolean }>("scroll", { direction: "down" })).scrolled);
    check(`an address that cannot be reached is an error, with no tab left`, /Could not open/.test(await message(b.send("open", { url: "http://localhost:1/", sites: ["localhost:1"] }))) && (await b.send<unknown[]>("tabs")).length === 2);
  }

  // The tab Chrome started with stands in for the user's own.
  const ours = await b.send<{ tabId: number }[]>("tabs");
  const { targetInfos } = await devtools("Target.getTargets");
  const worker = targetInfos.find((t: any) => t.type === "service_worker" && t.url.includes(extensionId()));
  const { sessionId } = await devtools("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
  const { result } = await devtools("Runtime.evaluate", {
    expression: "chrome.tabs.query({}).then((t) => t.map((x) => x.id))", awaitPromise: true, returnByValue: true,
  }, sessionId);
  const others = (result.value as number[]).filter((t) => !ours.some((x) => x.tabId === t));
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
  check(`a whole task runs, with a scripted model`, r.done && r.answer === "Hello Priya" && r.asked.length === 4, `${r.answer} ${r.asked.join(" / ")} ${JSON.stringify(r.results)}`);

  const tool = (name: string, input: Record<string, unknown>) => ({ name, input: { tabId: 1, ...input } });
  const look = (more = {}) => tool("read_page", { part: 1, frame: 0, ...more });
  await wait(500);
  const next = bridge = await connectBridge(20_000);
  const inExtension = (expression: string) => devtools("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId).then((r) => r.result.value);
  const held = await inExtension("(async () => attached.size + (await chrome.debugger.getTargets()).filter((t) => t.attached && t.tabId && /^http/.test(t.url)).length)()");
  check("the pages are let go when the agent leaves", held === 0, String(held));
  const long = await run(`Book a blocked drain visit at ${base}/start for Priya on 3 February 2027, hold 10:00, and give me the receipt number`, { bridge: () => next }, [
    [{ name: "open_tab", input: { url: `${base}/start` } }, look()],
    ({ ref }) => [tool("click", { ref: ref('"Book a visit"') }), look()],
    ({ ref }) => [
      tool("type_text", { ref: ref('"Your name"'), text: "Priya", submit: false }), tool("select_option", { ref: ref('"Service"'), option: "blocked drain" }),
      tool("type_text", { ref: ref('"Day"'), text: "2027-02-03", submit: false }), tool("click", { ref: ref('"Request a visit"') }),
    ],
    ({ page, last }) => {
      if (!/privacy.*covers it|covers it/.test(last.error)) throw new Error(`the banner should have been in the way: ${JSON.stringify(last)}`);
      return [tool("click", { ref: refOf(page, "Reject all") })];
    },
    [look()],
    ({ last }) => [look({ frame: last.embeddedFrames[0].frame })],
    ({ ref }) => [tool("select_option", { ref: ref('"Time"'), option: "10:00" }), tool("click", { ref: ref('"Hold"') })],
    [look({ frame: 1 })],
    ({ page }) => { if (!page.includes("Held 10:00")) throw new Error(page); return [look()]; },
    ({ ref }) => [tool("click", { ref: ref('"Request a visit"') }), look()],
    ({ ref }) => [tool("click", { ref: ref('"Receipt"') })],
    ({ last }) => [look({ tabId: Number(/opened tab (\d+)/.exec(last.note)?.[1]) })],
    ({ page }) => [{ name: "finish", input: { success: true, answer: /PL-\d+/.exec(page)?.[0] ?? "nothing" } }],
  ]);
  check(`a visit is booked over several pages, a frame and a new tab`, long.done && long.answer === "PL-77" && long.left === 0
    && JSON.stringify(long.results).includes("Blocked drain on 2027-02-03"), `${long.answer} ${JSON.stringify(long.results)}`);
  await wait(500);
  bridge = await connectBridge(20_000);
  // Only the button's effect: pressing Cancel on Chrome's own bar needs a person.
  await inExtension("void (stoppedByUser = true)");
  check("once stopped, nothing more runs", (await caught(bridge.send("tabs"))) instanceof BrowserStopped);
} catch (err) {
  check("the run finished", false, err instanceof Error ? err.stack : String(err));
} finally {
  bridge?.close();
  server.close();
  const gone = new Promise((r) => chrome.on("exit", r));
  chrome.kill();
  // A page that asks to keep the user can hold it open, with no one to answer.
  const force = setTimeout(() => chrome.kill("SIGKILL"), 5000);
  await gone;
  clearTimeout(force);
  await wait(500);
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failures ? `\n✗ ${failures} failed` : "\n✓ all passed");
process.exit(failures ? 1 : 0);
