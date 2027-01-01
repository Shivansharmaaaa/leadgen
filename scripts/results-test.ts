import { like } from "drizzle-orm";
import { db, appointments, contacts, conversations, events, leads, locations, messages, outreachAssignments, tenants } from "@/server/db";
import { getResults } from "@/server/queries/results";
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
    estimate?: number | null; lead?: boolean; job?: "confirmed" | "cancelled" | "no_show" | "completed"; byAi?: boolean; handovers?: number };
  const talk = async (tenantId: string, o: Talk) => {
    const at = o.at ?? OPEN, contactId = await person(tenantId);
    const [c] = await db.insert(conversations).values({ tenantId, contactId, channel: o.thread ? "voice" : "sms", externalThreadId: o.thread, createdAt: at }).returning();
    const message = { tenantId, conversationId: c.id, channel: c.channel, createdAt: at };
    if (o.inbound !== false) await db.insert(messages).values({ ...message, direction: "inbound", authorType: "contact", body: "hi" });
    if (o.reply !== null) await db.insert(messages).values({ ...message, direction: "outbound", authorType: "ai", body: "hello", status: o.reply ?? "sent" });
    const leadId = o.lead ? (await db.insert(leads).values({ tenantId, contactId, conversationId: c.id, sourceChannel: c.channel,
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
    await talk(a, { at: NIGHT, lead: true, estimate: 250.5, job: "completed" });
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

    console.log("\nCampaign lift");
    const lift = r.campaigns.find((c) => c.campaign === big);
    check("lift and its interval", lift?.enoughData === true && lift.significant && Math.abs(lift.absoluteLift - 0.3) < 1e-9 &&
      lift.ciLow > 0.17 && lift.ciLow < 0.18 && lift.ciHigh > 0.42 && lift.ciHigh < 0.43, lift ? `${lift.ciLow.toFixed(3)} to ${lift.ciHigh.toFixed(3)}` : "missing");
    check("another business's people in a same-named campaign don't count", lift?.treatmentN === 100 && lift.holdoutN === 50);
    const small = r.campaigns.find((c) => c.campaign === tiny);
    check("one person held back is not enough data, whatever the interval says", small?.enoughData === false && small.significant === true);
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
