import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider } from "@/server/agent/providers";
import { TOOL_DEFS } from "@/server/agent/tools";
import { BROWSER_TOOLS, printable, riskyUrl, runBrowserTask, siteOf } from "@/server/browser/agent";
import { connectBridge, SiteNotApproved, socketPath, type Bridge } from "@/server/browser/bridge";

/**
 * The browser agent without Chrome: what it asks before doing, and the native
 * host's two ends. `npm run browser:test:chrome` drives a real Chrome.
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

// ─── Rules ──────────────────────────────────────────────────────────────────
console.log("Rules");
check("customer agent has no browser tools",
  !TOOL_DEFS.some((t) => BROWSER_TOOLS.some((b) => b.name === t.name)));
check("www and bare host are one site", siteOf("https://www.a.com/x") === "a.com");
check("a port is a different site", siteOf("http://a.com:81/") === "a.com:81");
check("user info does not fake a site", siteOf("https://good.com@evil.com/") === "evil.com");
for (const url of ["javascript:alert(1)", "file:///etc/passwd", "chrome://settings", "data:text/html,x", "a.com"]) {
  check(`no site for ${url}`, siteOf(url) === null);
}
check("delete link is risky", riskyUrl("https://a.com/item/%64elete?id=1"));
check("blog post is not", !riskyUrl("https://a.com/blog/post/canceled-flights-are-fun"));
check("control characters are removed", printable("a\u001b[2Kb\u202ec\rd") === "a [2Kb c d");

// ─── Approvals ──────────────────────────────────────────────────────────────
type Scenario = { calls: { name: string; input: Record<string, unknown> }[]; element?: Record<string, unknown>; yes?: (q: string) => boolean; landsOn?: string; batch?: boolean };
async function play({ calls, element, yes = () => true, landsOn, batch }: Scenario) {
  ScriptedProvider.reset();
  ScriptedProvider.enqueue({ toolCalls: [{ name: "list_tabs", input: {} }] });
  for (const c of batch ? [calls] : calls.map((c) => [c])) ScriptedProvider.enqueue({ toolCalls: c });
  ScriptedProvider.enqueue("done");
  const sent: { action: string; params: Record<string, unknown> }[] = [];
  const asked: string[] = [];
  const bridge: Bridge = {
    async send(action, params = {}) {
      if (action === "read" && landsOn && !(params.sites as string[]).includes(landsOn)) throw new SiteNotApproved(landsOn);
      if (action === "tabs") return [{ tabId: 901, url: "https://a.com/" }] as never;
      sent.push({ action, params });
      if (action === "describe") return { role: "button", name: "Go", tag: "button", href: "", secret: false, ...element } as never;
      return { tabId: 901, url: "https://a.com/", dialogs: [], ...(action === "read" && { text: "PAGE" }) } as never;
    },
    close() {},
  };
  const answer = await runBrowserTask("t", {
    provider: new ScriptedProvider(), bridge, log() {},
    ask: async (q) => { asked.push(q); return yes(q); },
  });
  const results = ScriptedProvider.requests.at(-1)!.history.filter((h) => h.role === "tool").map((h) => h.content).slice(1); // after list_tabs
  return { actions: sent.map((s) => s.action), sent, asked, results, answer };
}
const open = { name: "open_tab", input: { url: "https://a.com/" } };
const click = { name: "click", input: { tabId: 1, ref: 5 } };
const type = { name: "type_text", input: { tabId: 1, ref: 5, text: "hi", submit: true } };
const read = { name: "read_page", input: { tabId: 1, part: 1 } };

console.log("Approvals");
{
  const r = await play({ calls: [open, { name: "open_tab", input: { url: "https://a.com/2" } }] });
  check("a site is asked about once", r.asked.length === 1 && r.actions.length === 2);
}
{
  const r = await play({ calls: [open, open], yes: () => false });
  check("a refused site is never opened or asked again", r.asked.length === 1 && r.actions.length === 0);
}
{
  const r = await play({ calls: [{ name: "open_tab", input: { url: "file:///etc/passwd" } }] });
  check("a local file is refused without asking", r.asked.length === 0 && r.actions.length === 0);
}
{
  const r = await play({ calls: [open, read], landsOn: "b.com" });
  check("a redirect to a new site asks before reading", r.asked.some((q) => q.includes("b.com")) && r.actions.includes("read"));
  const no = await play({ calls: [open, read], landsOn: "b.com", yes: (q) => !q.includes("b.com") });
  check("and a no keeps the page unread", !no.actions.includes("read") && !no.results.join().includes("PAGE"));
}
{
  const r = await play({ calls: [click] });
  check("a button asks, then clicks the same element", r.asked.length === 1 && r.asked[0].includes('"Go"')
    && r.actions.join() === "describe,click" && (r.sent[1].params.expect as { name: string }).name === "Go");
  const no = await play({ calls: [click], yes: () => false });
  check("a no means no click", no.actions.join() === "describe");
}
{
  const r = await play({ calls: [click], element: { role: "link", name: "Services", href: "https://a.com/s" } });
  check("a plain link opens by address", r.actions.join() === "describe,navigate");
  const risky = await play({ calls: [click], element: { role: "link", name: "Delete account", href: "https://a.com/s" }, yes: () => false });
  check("a risky link asks", risky.asked.length === 1 && risky.actions.join() === "describe");
  const js = await play({ calls: [click], element: { role: "link", name: "More", href: "javascript:go()" }, yes: () => false });
  check("a script link asks", js.asked.length === 1 && js.actions.join() === "describe");
}
{
  const r = await play({ calls: [type], yes: () => false });
  check("typing shows the text, the field and Enter", /"hi".*"Go".*press Enter/.test(r.asked[0]) && !r.actions.includes("type"));
  const pw = await play({ calls: [type], element: { role: "textbox", name: "Password", secret: true } });
  check("a password field is refused without asking", pw.asked.length === 0 && !pw.actions.includes("type"));
}
{
  const r = await play({ calls: [open, read, read, read] });
  check("only the last two page reads are kept", r.results.filter((x) => x.includes("PAGE")).length === 2
    && r.results.filter((x) => x.includes("dropped")).length === 1);
}

{
  const r = await play({ calls: [type, read], batch: true, yes: () => false });
  check("a failed call stops the rest of its batch", !r.actions.includes("read") && r.results[1].includes("Skipped"));
  const guess = await play({ calls: [open, click], batch: true });
  check("an element guessed before the page was seen is not touched", guess.actions.join() === "open" && guess.results[1].includes("Skipped"));
  const ids = await play({ calls: [read] });
  check("the model's tab 1 is Chrome's real tab", ids.sent[0].params.tabId === 901 && (await play({ calls: [{ name: "read_page", input: { tabId: 7, part: 1 } }] })).actions.length === 0);
  const part = await play({ calls: [open, { name: "read_page", input: { tabId: 0, part: 2 } }] });
  check("an unknown tab number means the last one used", part.sent[1].params.tabId === 901 && part.sent[1].params.offset === 8000);
  check("an answer without a page read carries a warning", r.answer.includes("Warning"));
  check("an answer after one does not", (await play({ calls: [read] })).answer === "done");
}

// ─── Native host ────────────────────────────────────────────────────────────
console.log("Native host");
const home = mkdtempSync(join(tmpdir(), "lg-"));
process.env.HOME = home;
const frame = (o: unknown) => {
  const body = Buffer.from(JSON.stringify(o));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
};
const host = spawn(process.execPath, ["browser/host.mjs"], { stdio: ["pipe", "pipe", "inherit"] });
const seen: string[] = [];
let inbox = Buffer.alloc(0);
// Plays the extension: echoes, in two pieces, so split frames are covered.
host.stdout.on("data", async (chunk: Buffer) => {
  inbox = Buffer.concat([inbox, chunk]);
  while (inbox.length >= 4 && inbox.length >= 4 + inbox.readUInt32LE(0)) {
    const size = inbox.readUInt32LE(0);
    const msg = JSON.parse(inbox.toString("utf8", 4, 4 + size));
    inbox = inbox.subarray(4 + size);
    seen.push(msg.action);
    if (!msg.id || msg.action === "silent") continue;
    const reply = frame(msg.action === "site" ? { id: msg.id, error: "x", needsSite: "b.com" }
      : msg.action === "bad" ? { id: msg.id, error: "broken" } : { id: msg.id, result: msg.params });
    host.stdin.write(reply.subarray(0, 3));
    setTimeout(() => host.stdin.write(reply.subarray(3)), 20);
  }
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const caught = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);
await wait(500);

check("socket is private to this user", (statSync(socketPath()).mode & 0o777) === 0o600 && (statSync(join(home, ".leadgen")).mode & 0o777) === 0o700);
const bridge = await connectBridge(300);
const big = { text: "é☎\n".repeat(20_000) };
check("a large message with newlines survives the round trip", JSON.stringify(await bridge.send("echo", big)) === JSON.stringify(big));
check("an unapproved site comes back as one", (await caught(bridge.send("site"))) instanceof SiteNotApproved);
check("an error comes back as one", (await caught(bridge.send("bad")))?.message === "broken");
check("silence times out", /in time/.test((await caught(bridge.send("silent")))?.message ?? ""));
const second = await connectBridge(300);
check("a second agent is turned away", /already running|closed/.test((await caught(second.send("echo")))?.message ?? ""));
bridge.close();
await wait(200);
check("the extension is told when the agent leaves", seen.at(-1) === "release");
const rival = spawn(process.execPath, ["browser/host.mjs"], { stdio: ["pipe", "ignore", "ignore"] });
check("a second browser does not steal the socket", await new Promise((r) => rival.on("exit", (code) => r(code === 1))));
const again = await connectBridge(300);
check("and the first still works", (await again.send<{ a: number }>("echo", { a: 1 })).a === 1);
host.stdin.end();
check("the host exits with Chrome", await new Promise((r) => host.on("exit", (code) => r(code === 0))));
check("and the agent is told", /closed/.test((await caught(again.send("echo")))?.message ?? ""));
rmSync(home, { recursive: true });

console.log(failures ? `\n✗ ${failures} failed` : "\n✓ all passed");
process.exit(failures ? 1 : 0);
