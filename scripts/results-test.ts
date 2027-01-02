import { readFileSync } from "node:fs";
import { eq, like } from "drizzle-orm";
import { db, appointments, contacts, conversations, events, leads, locations, messages, outreachAssignments, tenants } from "@/server/db";
import { getDashboard } from "@/server/queries/dashboard";
import { getResults } from "@/server/queries/results";
import { SOURCE_LABEL, sourceRoi } from "@/server/queries/source-roi";
import { businessDay, todaysBookings } from "@/server/queries/today";
import { LEAD_SOURCES } from "@/server/features/lead-intake";
import { testSlug } from "./test-tenant";

/**
 * The results page's numbers against known rows, with a second tenant beside
 * it whose rows must never be counted.
 *
 *   npm run results:test
 */
process.env.LLM_PROVIDER = "scripted";
for (const k of Object.keys(process.env)) if (k.startsWith("TWILIO_")) delete process.env[k];
delete process.env.SMTP_HOST;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const NOW = new Date("2026-06-15T18:00:00Z");
const OPEN = new Date("2026-06-10T15:00:00Z"); // Wednesday 11:00 in New York
const NIGHT = new Date("2026-06-11T02:00:00Z"); // Wednesday 22:00 in New York
const OLD = new Date("2026-04-01T15:00:00Z");

async function main() {
  const base = await testSlug("results-test");
  const mine = like(tenants.slug, `${base}%`);
  await db.delete(tenants).where(mine);

  const tenantFor = async (slug: string, hours = true) => {
    const [t] = await db.insert(tenants).values({ name: slug, slug, timezone: "America/New_York", settings: { currency: "USD" } }).returning();
    await db.insert(locations).values({ tenantId: t.id, name: "Main", timezone: "America/New_York",
      hours: hours ? [1, 2, 3, 4, 5].map((day) => ({ day, open: "08:00", close: "17:00" })) : [] });
    return t.id;
  };
  const person = async (tenantId: string) => (await db.insert(contacts).values({ tenantId, displayName: "Test" }).returning())[0].id;

  type Talk = { at?: Date; reply?: "sent" | "held_for_review" | "failed" | null; inbound?: boolean; thread?: string;
    estimate?: number | null; lead?: boolean; source?: string; job?: "confirmed" | "cancelled" | "no_show" | "completed"; byAi?: boolean; handovers?: number };
  const talk = async (tenantId: string, o: Talk) => {
    const at = o.at ?? OPEN, contactId = await person(tenantId);
    const [c] = await db.insert(conversations).values({ tenantId, contactId, channel: o.thread ? "voice" : "sms", externalThreadId: o.thread, createdAt: at }).returning();
    const message = { tenantId, conversationId: c.id, channel: c.channel, createdAt: at };
    if (o.inbound !== false) await db.insert(messages).values({ ...message, direction: "inbound", authorType: "contact", body: "hi" });
    if (o.reply !== null) await db.insert(messages).values({ ...message, direction: "outbound", authorType: "ai", body: "hello", status: o.reply ?? "sent" });
    const leadId = o.lead ? (await db.insert(leads).values({ tenantId, contactId, conversationId: c.id, sourceChannel: c.channel, source: o.source,
      estimatedValue: o.estimate == null ? null : String(o.estimate), createdAt: at }).returning())[0].id : null;
    const book = async () => {
      const [a] = await db.insert(appointments).values({ tenantId, contactId, leadId, service: "Repair", startsAt: NOW, endsAt: NOW, status: o.job, createdAt: at }).returning();
      if (o.byAi !== false) await db.insert(events).values({ tenantId, type: "appointment_booked", conversationId: c.id, payload: { appointmentId: a.id }, createdAt: at });
    };
    if (o.job) await book();
    for (let i = 0; i < (o.handovers ?? 0); i++) await db.insert(events).values({ tenantId, type: "escalated_to_human", conversationId: c.id, createdAt: at });
    return { book };
  };
  const campaign = async (tenantId: string, name: string, treated: [number, number], held: [number, number], at = OPEN) => {
    for (const [cohort, [n, won]] of [["treatment", treated], ["holdout", held]] as const) {
      if (!n) continue;
      const people = await db.insert(contacts).values(Array.from({ length: n }, () => ({ tenantId }))).returning({ id: contacts.id });
      await db.insert(outreachAssignments).values(people.map((p, i) => ({ tenantId, contactId: p.id, campaign: name, cohort, converted: i < won, assignedAt: at })));
    }
  };

  try {
    const a = await tenantFor(base), b = await tenantFor(`${base}-other`), empty = await tenantFor(`${base}-empty`, false);

    const first = await talk(a, { lead: true, estimate: 400, job: "confirmed" });
    await first.book(); // a second visit for the same lead
    await talk(a, { at: NIGHT, lead: true, source: "ai_assistant", estimate: 250.5, job: "completed" });
    await talk(a, { at: NIGHT, lead: true, estimate: null, job: "confirmed" });
    await talk(a, { lead: true, estimate: 9000, job: "cancelled" });
    await talk(a, { lead: true, estimate: 7000, job: "no_show" });
    await talk(a, { lead: true, estimate: 5000, job: "confirmed", byAi: false });
    await talk(a, { handovers: 2 });
    await talk(a, { reply: "held_for_review" });
    await talk(a, { reply: "failed" });
    await talk(a, { reply: null });
    await talk(a, { inbound: false }); // a campaign text nobody answered
    await talk(a, { at: OLD, lead: true, estimate: 3000, job: "confirmed", handovers: 1 });
    await talk(a, { at: NIGHT, thread: `browser_${process.pid}`, lead: true, estimate: 6000, job: "confirmed", handovers: 1 });
    for (let i = 0; i < 3; i++) await talk(b, { at: NIGHT, lead: true, estimate: 1111, job: "confirmed", handovers: 1 });

    const big = `${base}-big`, tiny = `${base}-tiny`;
    await campaign(a, big, [100, 40], [50, 5]);
    await campaign(a, tiny, [6, 3], [1, 0]);
    await campaign(a, `${base}-old`, [40, 20], [40, 2], OLD);
    await campaign(b, `${base}-theirs`, [60, 30], [60, 5]);
    await campaign(b, big, [60, 60], [60, 0]); // the same campaign name at another business

    const r = (await getResults(base, 30, NOW))!;
    console.log("\nKnown rows");
    check("conversations: only ones the AI answered", r.conversationsHandled === 7, String(r.conversationsHandled));
    check("outside opening hours, on the business's clock", r.outsideHours === 2, String(r.outsideHours));
    check("leads captured", r.leadsCaptured === 6, String(r.leadsCaptured));
    check("jobs the AI booked: not cancelled, no-show, staff-made or old", r.booked.standing === 4 && r.booked.cancelled === 1 && r.booked.noShow === 1, JSON.stringify(r.booked));
    check("estimated value counts a lead once", r.estimate.total === 650.5, String(r.estimate.total));
    check("and says how many jobs it rests on", r.estimate.jobsWithEstimate === 3 && r.estimate.jobs === 4);
    check("handovers count conversations, not events", r.handovers === 1, String(r.handovers));
    check("test calls from /voice are left out and said so", r.testCallsLeftOut === 1);
    check("not labelled as demo", r.demo === false);

    check("where the leads came from, AI assistants by name", JSON.stringify(r.leadSources) === '[{"source":"sms","leads":5},{"source":"ai_assistant","leads":1}]', JSON.stringify(r.leadSources));
    check("every lead source has a name to show", LEAD_SOURCES.every((s) => SOURCE_LABEL[s]));
    check("and a cost: $300 a month, two leads, one booking", JSON.stringify(sourceRoi([{ source: "ai_assistant", leads: 2, booked: 1 }], { ai_assistant: 300 }, 30)[0]) ===
      '{"source":"ai_assistant","leads":2,"booked":1,"spend":300,"costPerLead":150,"costPerBooked":300}');

    console.log("\nToday, on the business's clock");
    const hoursIn = (at: string, tz: string) => { const d = businessDay(new Date(at), tz); return `${d.from.toISOString()} ${(d.to.getTime() - d.from.getTime()) / 3600_000}h`; };
    const serverZone = process.env.TZ;
    process.env.TZ = "America/New_York";
    const changeDay = hoursIn("2027-03-14T15:00:00Z", "America/New_York");
    if (serverZone === undefined) delete process.env.TZ; else process.env.TZ = serverZone;
    check("the day the clocks go forward is a day on a server in that zone too", changeDay === "2027-03-14T05:00:00.000Z 23h", changeDay);
    check("late evening in New York is still that day, though it is tomorrow in UTC", hoursIn("2026-06-16T02:00:00Z", "America/New_York") === "2026-06-15T04:00:00.000Z 24h");
    check("the days the clocks change are 23 and 25 hours", hoursIn("2026-03-08T12:00:00Z", "America/New_York").endsWith(" 23h") && hoursIn("2026-10-25T12:00:00Z", "Europe/London").endsWith(" 25h"));
    const c = await tenantFor(`${base}-today`), who = await person(c);
    const at = (iso: string, service: string, status: "confirmed" | "cancelled" | "completed" = "confirmed", tenantId = c, contactId = who) =>
      db.insert(appointments).values({ tenantId, contactId, service, status, startsAt: new Date(iso), endsAt: new Date(iso), createdAt: OLD });
    await at("2026-06-16T01:00:00Z", "9pm today");
    await at("2026-06-15T13:00:00Z", "9am today", "completed");
    await at("2026-06-15T02:00:00Z", "10pm yesterday");
    await at("2026-06-16T13:00:00Z", "9am tomorrow");
    await at("2026-06-15T15:00:00Z", "called off", "cancelled");
    await at("2026-06-15T15:00:00Z", "someone else's", "confirmed", b, await person(b));
    const day = await todaysBookings(c, "America/New_York", new Date("2026-06-15T16:00:00Z"));
    check("today's bookings in order, however long ago they were made", day.map((x) => x.service).join() === "9am today,9pm today", day.map((x) => x.service).join());
    await db.update(locations).set({ timezone: "Pacific/Auckland" }).where(eq(locations.tenantId, c));
    await at(new Date().toISOString(), "now");
    const dash = (await getDashboard(`${base}-today`, 30))!;
    check("the dashboard lists them, in the location's time zone", dash.timezone === "Pacific/Auckland" && dash.today.some((x) => x.service === "now"));

    console.log("\nOn a phone");
    const css = readFileSync("src/app/dashboard/table.module.css", "utf8");
    const page = readFileSync("src/app/dashboard/page.tsx", "utf8");
    check("tables stack on a narrow screen, and are never cut off", /@media \(max-width: 700px\)[\s\S]*display: block/.test(css) && /\.box \{[^}]*overflow-x: auto/.test(css) && !/overflow: "hidden"/.test(page) && !page.includes("<table"));
    check("no trade words on the dashboard, results or settings pages", ["dashboard", "results", "settings"].every((p) =>
      !/[">\s](jobs?|technicians?|AC repair)[\s"<.?,]/i.test(readFileSync(`src/app/${p}/page.tsx`, "utf8").replace(/^\s*\/\/.*$/gm, ""))));

    console.log("\nCampaign lift");
    const lift = r.campaigns.find((c) => c.campaign === big);
    check("lift and its interval", lift?.enoughData === true && lift.significant && Math.abs(lift.absoluteLift - 0.3) < 1e-9 &&
      lift.ciLow > 0.17 && lift.ciLow < 0.18 && lift.ciHigh > 0.42 && lift.ciHigh < 0.43, lift ? `${lift.ciLow.toFixed(3)} to ${lift.ciHigh.toFixed(3)}` : "missing");
    check("another business's people in a same-named campaign don't count", lift?.treatmentN === 100 && lift.holdoutN === 50);
    const small = r.campaigns.find((c) => c.campaign === tiny);
    check("one person held back is not enough data, whatever the interval says", small?.enoughData === false && small.significant === true);
    const shown = (await getDashboard(r.tenant.slug))!.liftReports;
    check("the dashboard is as careful as the results page", shown.find((c) => c.campaign === tiny)?.enoughData === false && shown.find((c) => c.campaign === big)?.enoughData === true &&
      page.includes("x.enoughData && x.significant ?"));
    check("only this business's campaigns from the window", r.campaigns.length === 2, r.campaigns.map((c) => c.campaign).join(", "));

    console.log("\nOther tenants");
    const other = (await getResults(`${base}-other`, 30, NOW))!;
    check("the other business sees its own numbers", other.conversationsHandled === 3 && other.booked.standing === 3 && other.estimate.total === 3333 && other.handovers === 3);
    const none = (await getResults(`${base}-empty`, 30, NOW))!;
    check("a new business is all zeros, with no value claimed", none.conversationsHandled === 0 && none.leadsCaptured === 0 && none.booked.standing === 0 &&
      none.estimate.total === null && none.campaignsRun === 0);
    check("no opening hours: after-hours is unknown, not zero", none.outsideHours === null);
    check("an unknown business is null", (await getResults(`${base}-nope`, 30, NOW)) === null);
  } finally {
    await db.delete(tenants).where(mine);
  }

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
