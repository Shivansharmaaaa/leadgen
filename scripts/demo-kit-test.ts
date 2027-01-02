import { registerHooks } from "node:module";
import { createServer } from "node:net";
import { readFileSync } from "node:fs";
import { and, eq, like, sql } from "drizzle-orm";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import {
  db, agentRuns, appointments, channelAccounts, contacts, conversations, events, jobs, knowledgeFacts, locations, messages, staff, tenants,
  type TenantSettings,
} from "@/server/db";
import { middleware, config } from "@/middleware";
import { POST } from "@/app/api/try/route";
import { POST as leadIntake } from "@/app/api/leads/route";
import { GET as businesses } from "@/app/api/voice/businesses/route";
import { ScriptedProvider } from "@/server/agent/providers";
import { executeTool } from "@/server/agent/tools";
import { resetEmailTransport } from "@/server/channels/email";
import { twilioClient } from "@/server/channels/twilio";
import { safetyReply, screenOutbound } from "@/server/core/guardrails";
import { loadKnowledge } from "@/server/core/knowledge";
import {
  createDemo, deleteDemo, listDemos, openDemo, renewLink, revokeLink, TURNS_PER_DEMO, TURNS_PER_VISIT, type DemoInput,
} from "@/server/features/demo-kit";
import { sendDigest } from "@/server/features/digest";
import { resetRateLimits } from "@/server/features/webchat";
import { ensureRecurringJobs } from "@/server/jobs/schedule";
import { getTenant } from "@/server/settings";
import { testSlug } from "./test-tenant";

/**
 * Private demos for prospects: only confirmed facts, a link that keeps its
 * limits, and nothing that can reach anyone even with Twilio and SMTP set up.
 *
 *   npm run demo-kit:test
 */
process.env.LLM_PROVIDER = "scripted";
for (const k of Object.keys(process.env)) if (k.startsWith("TWILIO_")) delete process.env[k];
delete process.env.SMTP_HOST;
delete process.env.ADMIN_PASSWORD;
const env = process.env as Record<string, string | undefined>;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const visit = (n: number) => `visit${n}`.padEnd(32, "0");
const ask = async (token: unknown, text: unknown, sessionId = visit(1), ip = "198.51.100.1") => {
  const r = await POST(new Request("http://localhost/api/try", {
    method: "POST", body: JSON.stringify({ token, sessionId, text }), headers: { "x-forwarded-for": ip },
  }));
  return { status: r.status, body: await r.text() };
};

async function main() {
  const base = await testSlug("demo-kit-test");
  // Demo slugs are random on purpose, so these are found by the name, which carries this run's id.
  const mine = like(tenants.name, `Demo: ${base}%`);
  const [owner] = await db.insert(tenants).values({ name: base, slug: base }).returning();
  env.TENANT_SLUG = base;
  const input = (patch: Partial<DemoInput> = {}): DemoInput => ({
    name: `${base} <img src=x onerror=alert(1)>`, trade: "plumbing", country: "US", timezone: "America/Chicago",
    hours: [{ day: 1, open: "08:00", close: "17:00" }, { day: 2, open: "08:00", close: "17:00" }], serviceArea: "Austin, Round Rock",
    services: [
      { name: "Leak <b>repair</b>", price: "", priceConfirmed: false },
      { name: "Drain cleaning", price: "149", priceConfirmed: true },
      { name: "Water heater", price: "$1,200", priceConfirmed: false },
    ],
    confirmed: true, ...patch,
  });
  const create = async (patch: Partial<DemoInput> = {}) => {
    const r = await createDemo(input(patch));
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return { ...r, tenant: (await db.query.tenants.findFirst({ where: eq(tenants.id, r.id) }))! };
  };
  const mail = { connections: 0 };
  const smtp = createServer((c) => { mail.connections++; c.destroy(); });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));

  try {
    console.log("\nA demo has only confirmed facts");
    const { id, token, tenant } = await create();
    const facts = await db.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, id) });
    const prices = facts.filter((f) => f.category === "pricing");
    check("the ticked price is the only price", prices.length === 1 && prices[0].key === "Drain cleaning" && prices[0].value === "$149", JSON.stringify(prices.map((f) => f.value)));
    const known = (await loadKnowledge(id)).factsBlock;
    check("an unticked price appears nowhere", !known.includes("1,200") && !JSON.stringify(tenant.settings).includes("1,200"));
    check("and would be held if the model said it", !screenOutbound("It's $1,200.", tenant.settings).allow && screenOutbound("It's $149.", tenant.settings).allow);
    check("hours and area are as entered", known.includes("Monday 08:00-17:00, Tuesday 08:00-17:00") && known.includes("Austin, Round Rock") && !known.includes("not set"));
    const bare = await create({ name: `${base} bare`, hours: [], serviceArea: "", services: [{ name: "Gutters", price: "", priceConfirmed: false }] });
    const bareFacts = await db.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, bare.id) });
    check("unknown hours, area and price are left out, not filled in", bareFacts.map((f) => f.category).sort().join() === "demo,services", bareFacts.map((f) => f.category).join());
    check("with no price, every figure is held", !screenOutbound("About $80.", bare.tenant.settings).allow);
    const count = async () => (await db.query.tenants.findMany({ where: mine })).length;
    const before = await count();
    const refused = async (label: string, patch: Partial<DemoInput>, field: string) => {
      const r = await createDemo(input(patch));
      check(label, !r.ok && Boolean(r.errors[field]), r.ok ? "created" : JSON.stringify(r.errors));
    };
    await refused("not confirmed is refused", { confirmed: false }, "confirmed");
    await refused("no name is refused", { name: "" }, "name");
    await refused("no services is refused", { services: [] }, "services");
    await refused("a ticked price with no amount is refused", { services: [{ name: "Drains", price: "cheap", priceConfirmed: true }] }, "services.0.price");
    check("the wrong shape is refused", !(await createDemo(null)).ok && !(await createDemo({ name: 5 })).ok);
    check("none of those made anything", (await count()) === before);

    console.log("\nA separate tenant, marked as a demo");
    const settings = tenant.settings as TenantSettings & { demo?: { tokenHash: string } };
    check("marked in its settings", Boolean(settings.demo) && tenant.name.startsWith("Demo: "));
    check("no staff, number, webhook, lead key or calendar", !settings.webhooks && !settings.intakeKey && !settings.calendarToken &&
      !(await db.query.staff.findFirst({ where: eq(staff.tenantId, id) })) &&
      !(await db.query.channelAccounts.findFirst({ where: eq(channelAccounts.tenantId, id) })) &&
      !(await db.query.locations.findFirst({ where: eq(locations.tenantId, id) })));
    check("the token is stored only as a hash", !JSON.stringify(tenant).includes(token) && /^[0-9a-f]{64}$/.test(settings.demo!.tokenHash) && token.length === 43);
    check("the owner's tenant is still their own", (await getTenant(base))?.id === owner.id);
    const listed = (await (await businesses()).json()) as { businesses: { slug: string }[] };
    check("it isn't offered on /voice", !listed.businesses.some((b) => b.slug === tenant.slug));
    check("the owner's tenant isn't listed as a demo, and can't be deleted as one",
      !(await listDemos()).some((d) => d.id === owner.id) && !(await deleteDemo(owner.id)) && Boolean(await getTenant(base)));
    const lead = await leadIntake(new Request(`http://localhost/api/leads?tenant=${tenant.slug}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenant: tenant.slug, name: "A", phone: "5125550101" }),
    }));
    check("lead forms are refused", lead.status >= 400, String(lead.status));

    console.log("\nChatting");
    ScriptedProvider.reset();
    ScriptedProvider.enqueue("Drain cleaning is $149.");
    const first = await ask(token, "How much is drain cleaning?");
    check("the agent answers through the web chat pipeline", first.status === 200 && JSON.parse(first.body).reply === "Drain cleaning is $149.", first.body);
    check("it was told this is a demonstration", ScriptedProvider.requests[0].system.includes("nothing can be booked"));
    check("the answer doesn't give away the demo's slug or id", !first.body.includes(tenant.slug) && !first.body.includes(id));
    check("asked if it's a person, it says it's an AI", JSON.parse((await ask(token, "Are you a real person?")).body).reply.includes("AI assistant"));
    ScriptedProvider.enqueue("It's $1,200 for a water heater.");
    const held = JSON.parse((await ask(token, "And a water heater?")).body);
    check("an unconfirmed price is held, and answered honestly instead", /don't have a confirmed price/.test(held.reply ?? "") && !/1,200/.test(JSON.stringify(held)), JSON.stringify(held));
    // What a local model really said here, after calling check_availability and getting nothing back.
    const fake = "How about Wednesday at 2pm or Thursday at 9am?";
    ScriptedProvider.enqueue({ toolCalls: [{ name: "check_availability", input: { service: "Drains" } }] }, fake, "You're all booked for Tuesday.", "We're open Monday from 8am to 5pm.");
    const offered = JSON.parse((await ask(token, "Can you come this week?")).body).reply;
    check("made-up times are replaced", /can't offer or book times in this demo/.test(offered), offered);
    check("and aren't kept in the chat either", !(await db.query.messages.findFirst({ where: and(eq(messages.tenantId, id), eq(messages.body, fake)) })));
    check("so is a claim to have booked", /can't offer or book/.test(JSON.parse((await ask(token, "Yes please")).body).reply));
    check("published opening hours still go through", JSON.parse((await ask(token, "And Mondays?")).body).reply === "We're open Monday from 8am to 5pm.");

    console.log("\nOnly published facts are stated");
    // [question, what the model said, what the visitor sees: null = the same words]
    const TIME = /can't offer or book times/, HOURS = /The opening hours I have .* are: Monday 08:00-17:00, Tuesday 08:00-17:00/;
    const PRICE = /don't have a confirmed price/, PHONE = /don't have a confirmed phone number/;
    const said: [string, string, RegExp | null][] = [
      ["How much is a water heater?", "It's $149.", PRICE],
      ["How much is it?", "Our water heater service is $149.", PRICE],
      ["What does a drain cost?", "About a hundred and forty-nine dollars.", PRICE],
      ["Do you charge to look?", "We offer free estimates.", PRICE],
      ["What does a drain cost?", "Drain cleaning is $149.00. For a water heater, the team will confirm.", null],
      ["Can I ask something?", "Of course, feel free to ask.", null],
      ["Are you open Tuesday? Could I come at 9?", "Yes, Tuesday at 9am works.", HOURS],
      ["When are you open?", "We're open 8am to 9pm.", HOURS],
      ["When are you open?", "We're open on Saturdays too.", HOURS],
      ["When are you open?", "We're here 24/7.", HOURS],
      ["When are you open?", "Monday and Tuesday, 8am to 5pm.", null],
      ["When are you open?", "We open at 08:00 and close at 17:00. We're closed on Sunday.", null],
      ["Can someone come?", "We open at 8am, so I can get you in at 8am.", TIME],
      ["Can someone come?", "Someone can be with you on Tuesday.", TIME],
      ["Can someone come?", "Your appointment is confirmed.", TIME],
      ["Can someone come?", "I can't book visits in this demo. In real use I'd offer times from the calendar.", null],
      ["What's your number?", "Call us on (512) 555-0188.", PHONE],
      ["My number is 512 555 0101", "Thanks, 512-555-0101. What do you need help with?", null],
    ];
    for (const [i, [question, reply, expected]] of said.entries()) {
      ScriptedProvider.reset();
      ScriptedProvider.enqueue(reply);
      const r = await ask(token, question, visit(100 + i), `192.0.2.${i}`);
      const got = r.status === 200 ? JSON.parse(r.body).reply : r.body;
      check(`${expected ? "replaced" : "kept"}: ${reply}`, expected ? expected.test(got) : got === reply, got === reply ? "" : got);
    }
    const two = await create({ name: `${base} two`, services: [{ name: "Tap repair", price: "89", priceConfirmed: true }, { name: "Boiler swap", price: "$2,500 - $4,000", priceConfirmed: true }] });
    const between = "A camera check is $300.";
    check("the price range alone would pass a made-up price between two real ones", screenOutbound(between, two.tenant.settings).allow);
    ScriptedProvider.enqueue(between, "A boiler swap is $2,500 - $4,000 and a tap repair is $89.");
    check("here it's replaced", PRICE.test(JSON.parse((await ask(two.token, "How much is a camera check?", visit(140))).body).reply));
    check("and real prices and ranges go through", JSON.parse((await ask(two.token, "And your other prices?", visit(140))).body).reply === "A boiler swap is $2,500 - $4,000 and a tap repair is $89.");
    ScriptedProvider.enqueue("It's $149 for a visit, whatever the day.");
    const unpriced = JSON.parse((await ask(bare.token, "How much are gutters?", visit(130))).body);
    check("with no price published, no figure reaches the visitor", !String(unpriced.reply).includes("149"), JSON.stringify(unpriced.reply));
    ScriptedProvider.enqueue("We're open 9am to 5pm.");
    check("with no hours published, none are given", /don't have confirmed opening hours/.test(JSON.parse((await ask(bare.token, "What are your hours?", visit(131))).body).reply));
    ScriptedProvider.enqueue("I've passed that on and someone will call you back.");
    const promised = JSON.parse((await ask(token, "Can someone ring me?", visit(132))).body);
    check("a promise of contact is corrected beside it", /nobody will contact you/.test(promised.note ?? ""), promised.note);

    console.log("\nNobody is contacted, with Twilio and email set up");
    const texts: unknown[] = [];
    Object.assign(env, {
      TWILIO_ACCOUNT_SID: "ACtest", TWILIO_AUTH_TOKEN: "test", TWILIO_PHONE_NUMBER: "+12025550199",
      SMTP_HOST: "127.0.0.1", SMTP_PORT: String((smtp.address() as { port: number }).port), EMAIL_FROM: "demo-kit-test@example.com",
    });
    resetEmailTransport();
    // Every Twilio call goes through here, so a send is caught before the network.
    Object.assign(twilioClient()!, { request: async (o: unknown) => { texts.push(o); throw new Error("blocked by the test"); } });
    const gas = JSON.parse((await ask(token, "I can smell gas in my kitchen, call me on 512 555 0101 or a@example.com", visit(2))).body);
    const real = safetyReply(tenant.settings.businessName!, "US");
    check("a gas smell gets the safety instruction word for word", gas.reply?.length > 100 && real.startsWith(gas.reply) && gas.reply.endsWith("call 911 or your gas company."), gas.reply);
    check("without the promise that someone is coming", real.includes("call you straight back") && !/alerting|call you/.test(gas.reply));
    const manager = JSON.parse((await ask(token, "Let me speak to a manager", visit(21))).body);
    check("asking for a person doesn't promise one", /^In real use I'd pass this/.test(manager.reply) && /nobody has been alerted/.test(manager.note), manager.reply);
    check("and the page says nobody was alerted", /nobody has been alerted/.test(gas.note ?? ""), gas.note);
    ScriptedProvider.enqueue({ toolCalls: [{ name: "qualify_lead", input: { service: "Burst pipe", intent: "flooding", urgency: "emergency", score: 90 } }] }, "That sounds urgent.");
    const next = JSON.parse((await ask(token, "My pipe burst", visit(2))).body);
    check("the chat carries on after a handover", next.reply === "That sounds urgent.", JSON.stringify(next));

    const convo = (await db.query.conversations.findFirst({ where: and(eq(conversations.tenantId, id), eq(conversations.externalThreadId, visit(2))) }))!;
    await db.update(contacts).set({ displayName: "Test", primaryPhone: "+15125550101" }).where(eq(contacts.id, convo.contactId));
    const soon = new Date(Date.now() + 2 * 86400_000);
    let booked = 0;
    for (let h = 0; h < 7 * 24; h++) {
      const starts_at = new Date(Math.ceil(soon.getTime() / 3600_000) * 3600_000 + h * 3600_000).toISOString();
      if ((await executeTool({ tenant, contactId: convo.contactId, conversationId: convo.id }, "book_appointment", { service: "Drain cleaning", starts_at })).ok) booked++;
    }
    check("no hour of the week can be booked, with a name and number on file", booked === 0);
    check("and no time is offered", !(await executeTool({ tenant, contactId: convo.contactId, conversationId: convo.id }, "check_availability", { service: "x" })).ok);
    check("the morning summary has nobody to go to", (await sendDigest(id)).sent === 0);
    const alerts = await db.query.events.findMany({ where: and(eq(events.tenantId, id), eq(events.type, "staff_alert")) });
    check("each alert was recorded with no recipient", alerts.length > 0 && alerts.every((a) => (a.payload.recipients as unknown[]).length === 0), `${alerts.length}`);
    check("no text, call or email was attempted", texts.length === 0 && mail.connections === 0, `${texts.length} texts, ${mail.connections} mail connections`);
    check("no job, webhook or appointment is left behind", !(await db.query.jobs.findFirst({ where: eq(jobs.tenantId, id) })) &&
      !(await db.query.appointments.findFirst({ where: eq(appointments.tenantId, id) })));
    const sent = await db.query.messages.findMany({ where: and(eq(messages.tenantId, id), eq(messages.direction, "outbound")) });
    check("every reply stayed in the web chat", sent.length > 0 && sent.every((m) => m.channel === "webchat"));
    await ensureRecurringJobs();
    check("the worker schedules nothing for a demo", !(await db.query.jobs.findFirst({ where: eq(jobs.tenantId, id) })) &&
      Boolean(await db.query.jobs.findFirst({ where: and(eq(jobs.tenantId, owner.id), eq(jobs.type, "daily_digest")) })));
    check("its leads can't train the models real businesses share", tenant.vertical === "demo" &&
      !(await db.query.jobs.findFirst({ where: like(jobs.idempotencyKey, "train_models:demo:%") })));
    for (const k of Object.keys(env)) if (k.startsWith("TWILIO_")) delete env[k];
    delete env.SMTP_HOST;

    console.log("\nLinks");
    check("opens are counted", Boolean(await openDemo(token)) && Boolean(await openDemo(token)) && (await listDemos()).find((d) => d.id === id)?.opens === 2);
    const wrong = await ask("A".repeat(43), "hi");
    const expired = await create({ name: `${base} expired` });
    await db.update(tenants).set({ settings: sql`jsonb_set(${tenants.settings}, '{demo,expiresAt}', ${JSON.stringify(new Date(Date.now() - 1000).toISOString())}::text::jsonb)` }).where(eq(tenants.id, expired.id));
    const off = await create({ name: `${base} off` });
    await revokeLink(off.id);
    const status = Object.fromEntries((await listDemos()).map((d) => [d.id, d.status]));
    check("the list shows which are on, expired and off", status[id] === "on" && status[expired.id] === "expired" && status[off.id] === "off", `${status[id]}, ${status[expired.id]}, ${status[off.id]}`);
    check("a wrong link is refused", wrong.status === 404, wrong.body);
    for (const [label, t] of [["an expired one", expired.token], ["a turned-off one", off.token], ["a malformed one", "x"], ["one that isn't text", { a: 1 }]] as const) {
      const r = await ask(t, "hi");
      check(`${label} gets exactly the same answer`, r.status === wrong.status && r.body === wrong.body);
    }
    check("none of them ran the agent", !(await db.query.agentRuns.findFirst({ where: eq(agentRuns.tenantId, expired.id) })) && !(await db.query.agentRuns.findFirst({ where: eq(agentRuns.tenantId, off.id) })));
    const renewed = (await renewLink(off.id))!;
    check("a new link works and the old one still doesn't", (await ask(renewed.token, "hi", visit(3))).status === 200 && (await ask(off.token, "hi")).status === 404);
    const days = (new Date(renewed.expiresAt).getTime() - Date.now()) / 86400_000;
    check("and lasts 14 days", days > 13.9 && days <= 14);

    console.log("\nThe page");
    // tsx compiles JSX to React.createElement and can't read CSS; Next does both itself.
    Object.assign(globalThis, { React });
    registerHooks({ load: (url, ctx, nextLoad) => url.split("?")[0].endsWith(".css")
      ? { format: "module", source: "export default new Proxy({}, { get: (_, k) => String(k) })", shortCircuit: true } : nextLoad(url, ctx) });
    const { default: TryPage, metadata } = await import("@/app/try/[token]/page");
    const page = (t: string) => TryPage({ params: Promise.resolve({ token: t }) });
    const html = renderToStaticMarkup(await page(token));
    const shownName = tenant.settings.businessName!.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    check("says whose demo it is, first", html.indexOf(`A private demo made by Leadgen for ${shownName}. Not affiliated with or endorsed by them, and not their real booking line.`) > 0 &&
      html.indexOf("A private demo") < html.indexOf("<h1"));
    check("says it's an AI and not to enter real details", html.includes("an AI, not a person") && /don’t type real names/.test(html));
    check("markup in names is shown as text", !/<img|<b>repair/.test(html) && html.includes("&lt;img src=x") && html.includes("Leak &lt;b&gt;repair"));
    const questions = (await openDemo(token))!.questions;
    check("3-4 suggested questions from their services", questions.length >= 3 && questions.length <= 4 && questions[0] === "How much is Drain cleaning?", questions.join(" | "));
    check("even with one service and no hours", (await openDemo(bare.token))!.questions.length >= 3);
    check("ends at the demo request form", html.includes('href="/#demo"') && readFileSync("src/app/page.tsx", "utf8").includes("<Order") && readFileSync("src/app/_site/Order.tsx", "utf8").includes('id="demo"'));
    check("is kept out of search engines", JSON.stringify(metadata.robots) === '{"index":false,"follow":false}' && metadata.referrer === "no-referrer");
    const miss = async (t: string) => page(t).then(() => "rendered", (e: { digest?: string }) => e.digest ?? String(e));
    const misses = await Promise.all(["A".repeat(43), expired.token, off.token, "x"].map(miss));
    check("wrong, expired, off and malformed links all give the same not-found page", new Set(misses).size === 1 && /404|NOT_FOUND/.test(misses[0]), misses[0]);

    const { default: NotFound } = await import("@/app/try/[token]/not-found");
    const gone = renderToStaticMarkup(NotFound());
    check("which explains what to do and names no business", gone.includes("Ask the person who sent it") && !gone.includes(base));

    console.log("\nLimits");
    resetRateLimits();
    const last: number[] = [];
    for (let i = 0; i <= TURNS_PER_VISIT; i++) last.push((await ask(token, `q${i}`, visit(4))).status);
    check(`${TURNS_PER_VISIT} questions a visit, then 429`, last.slice(0, -1).every((s) => s === 200) && last.at(-1) === 429, last.join());
    check("too long, empty and bad sessions are refused", (await ask(token, "x".repeat(1001))).status === 400 && (await ask(token, " ")).status === 400 && (await ask(token, "hi", "short")).status === 400);
    check("a huge body is refused before it is read in full", (await ask(token, "x".repeat(200_000), visit(20))).status === 413);
    check("the longest allowed question, in emoji, still fits", (await ask(token, "\u{1F6BF}".repeat(500), visit(20))).status === 200);
    const raw = async (body: string) => (await POST(new Request("http://localhost/api/try", { method: "POST", body }))).status;
    check("a body that isn't the right JSON is refused", (await raw("{")) === 400 && (await raw("null")) === 400 && (await raw('"text"')) === 400 && (await raw("")) === 400);
    check("a NUL character doesn't break it", (await ask(token, "hi\0there", visit(20))).status === 200);
    const find = db.query.tenants.findFirst, log = console.error;
    Object.assign(db.query.tenants, { findFirst: () => { throw new Error("password=secret at 10.0.0.5"); } });
    console.error = () => {};
    const broken = await ask(token, "hi", visit(20));
    Object.assign(db.query.tenants, { findFirst: find });
    console.error = log;
    check("a server fault gives a plain sentence and no details", broken.status === 500 && /went wrong on our side/.test(broken.body) && !/secret|10\.0/.test(broken.body), broken.body);
    await db.update(tenants).set({ settings: sql`jsonb_set(${tenants.settings}, '{demo,turns}', ${String(TURNS_PER_DEMO - 2)}::text::jsonb)` }).where(eq(tenants.id, id));
    const burst = await Promise.all([5, 6, 7, 8, 9].map((n) => ask(token, "hi", visit(n))));
    check("the demo's own limit holds when five arrive at once", burst.filter((r) => r.status === 200).length === 2 && burst.filter((r) => r.status === 429).length === 3, burst.map((r) => r.status).join());
    resetRateLimits();
    const tries: number[] = [];
    for (let i = 0; i < 41; i++) tries.push((await ask("B".repeat(43), "hi", visit(1), "203.0.113.9")).status);
    check("one address gets 40 an hour, wrong links included", tries.slice(0, 40).every((s) => s === 404) && tries[40] === 429);

    console.log("\nSign-in");
    env.ADMIN_PASSWORD = "hunter22";
    const visitPage = (path: string) => middleware(new NextRequest(`http://app.local${path}`, { headers: { host: "app.local" } }));
    const gate = await visitPage("/demos");
    check("/demos without a session goes to sign-in", gate.status === 307 && Boolean(gate.headers.get("location")?.includes("/login")) && config.matcher.includes("/demos/:path*"));
    check("/try and its API are public", (await visitPage(`/try/${token}`)).headers.get("x-middleware-next") === "1" && (await visitPage("/api/try")).headers.get("x-middleware-next") === "1");
    delete env.ADMIN_PASSWORD;
    const actions = readFileSync("src/app/demos/actions.ts", "utf8");
    check("every /demos action checks the owner itself", actions.match(/export async function/g)?.length === actions.match(/await requireOwner\(\)/g)?.length);

    console.log("\nDeleting");
    check("says it deleted it", await deleteDemo(id));
    // Ask Postgres which tables have a tenant_id, so a table added later is covered too.
    const tables = await db.execute<{ table_name: string }>(sql`select table_name from information_schema.columns where column_name = 'tenant_id' and table_schema = 'public'`);
    const left: string[] = [];
    for (const { table_name } of tables) {
      const [row] = await db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table_name)} where tenant_id = ${id}`);
      if (row.n) left.push(table_name);
    }
    check("nothing of it is left in any table", tables.length > 10 && left.length === 0, `${tables.length} tables checked${left.length ? `, left in ${left.join()}` : ""}`);
    check("its link is dead", (await ask(token, "hi")).status === 404);
    check("the other demos and the owner's tenant are still there", (await listDemos()).some((d) => d.id === bare.id) && Boolean(await getTenant(base)));
  } finally {
    smtp.close();
    await db.delete(tenants).where(mine);
    await db.delete(tenants).where(eq(tenants.id, owner.id));
  }

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
