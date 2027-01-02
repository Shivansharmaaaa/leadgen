import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, tenants, locations, contacts, leads, jobs, messages, quotes, appointments, calls, conversations, events, type TenantSettings } from "@/server/db";
import { registerAdapter } from "@/server/channels/registry";
import { smsAdapter } from "@/server/channels/twilio";
import { emailAdapter } from "@/server/channels/email";
import { handleInbound } from "@/server/core/ingest";
import { screenOutbound } from "@/server/core/guardrails";
import type { OutboundMessage } from "@/server/core/types";
import { eraseContact } from "@/server/features/erasure";
import {
  claimHeldFollowUp, decideQuote, editQuote, followUpText, followUpTimes, formatAmount, isExpired, parseAmount, quoteBoard, recordQuote, sendQuoteFollowUp,
} from "@/server/features/quotes";
import { HANDLERS } from "@/server/jobs/handlers";
import { getDashboard } from "@/server/queries/dashboard";
import { setQuoteFollowUps } from "@/server/settings";
import { POST as inbox } from "@/app/api/inbox/route";
import { testSlug } from "./test-tenant";

/**
 * Quotes: exact money, business-zone dates, one answer per quote, and at most
 * two follow-ups that stop for every reason they should. The real consent
 * gates run; only the last step, the provider, is a stand-in.
 *
 *   npm run quotes:test
 */
process.env.LLM_PROVIDER = "scripted";
for (const k of Object.keys(process.env)) if (/^(TWILIO_|SMTP_|ADMIN_PASSWORD)/.test(k)) delete process.env[k];

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const sent: OutboundMessage[] = [];
let crash = false;
for (const adapter of [smsAdapter, emailAdapter]) {
  registerAdapter({ ...adapter, async send(m) {
    sent.push(m);
    if (crash) throw new Error("the process died after the provider took it");
    return { status: "sent", externalId: null };
  } });
}

const TZ = "America/New_York";
const SENT = new Date("2026-06-01T18:00:00Z"); // Monday 2pm in New York
const DAY3 = new Date("2026-06-04T18:00:30Z"), DAY10 = new Date("2026-06-11T18:00:30Z");
const inZone = (d: Date, tz = TZ) => formatInTimeZone(d, tz, "yyyy-MM-dd HH:mm");

async function main() {
  const base = await testSlug("quotes-test");
  const mine = like(tenants.slug, `${base}%`);
  await db.delete(tenants).where(mine);
  let n = 0;
  const business = async (slug: string, settings: TenantSettings = {}) => {
    const [t] = await db.insert(tenants).values({ name: "Quote Test", slug, country: "US", timezone: "UTC", settings: { businessName: "Quote Test", ...settings } }).returning();
    await db.insert(locations).values({ tenantId: t.id, name: "Main", timezone: TZ, hours: [] });
    return t;
  };
  const person = async (tenantId: string, o: Partial<typeof contacts.$inferInsert> = {}) => {
    const [contact] = await db.insert(contacts).values({ tenantId, displayName: `Person ${++n}`, primaryPhone: `+1617555${2000 + n}`, smsConsent: true, createdAt: SENT, ...o }).returning();
    const [lead] = await db.insert(leads).values({ tenantId, contactId: contact.id, sourceChannel: "sms", service: "First appointment", createdAt: SENT }).returning();
    return { contact, lead };
  };
  const fields = { service: "Garden redesign", amount: "1,234.50" };
  const jobsOf = async (quoteId: string) => (await db.query.jobs.findMany({ where: eq(jobs.type, "quote_follow_up") }))
    .filter((j) => j.payload.quoteId === quoteId).sort((a, b) => Number(a.payload.step) - Number(b.payload.step));
  const reload = (id: string) => db.query.quotes.findFirst({ where: eq(quotes.id, id) });

  try {
    console.log("\nMoney");
    const reads: [string, string, string | null][] = [
      ["1250", "USD", "1250.00"], ["1,234.5", "USD", "1234.50"], ["$0.10", "USD", "0.10"], ["£99.99", "GBP", "99.99"], ["9999999999.99", "CAD", "9999999999.99"],
      ["1.234,50", "USD", null], ["12,34", "USD", null], ["10.005", "USD", null], ["-5", "USD", null], ["0", "USD", null], ["1e5", "USD", null], ["£5", "USD", null], ["about 50", "USD", null], ["10000000000", "USD", null], ["", "USD", null],
    ];
    for (const [raw, currency, want] of reads) check(`"${raw}" in ${currency} is ${want ?? "refused"}`, parseAmount(raw, currency) === want, String(parseAmount(raw, currency)));
    check("shown in the currency, pence only when there are some", [formatAmount("1234.50", "USD"), formatAmount("1250.00", "GBP"), formatAmount("9999999999.99", "USD"), formatAmount("80.00", "CAD", "narrowSymbol")].join(" ") === "$1,234.50 £1,250 $9,999,999,999.99 $80");

    console.log("\nDates, on the business's clock");
    const serverZone = process.env.TZ;
    const times = ["UTC", "America/New_York", "Pacific/Auckland", "Europe/London"].map((z) => {
      process.env.TZ = z;
      return [
        ...followUpTimes(SENT, TZ), ...followUpTimes(new Date("2026-06-02T03:30:00Z"), TZ), // 11:30pm Monday
        ...followUpTimes(new Date("2027-03-12T12:00:00Z"), TZ), // 7am, days before the clocks go forward
      ].map((d) => inZone(d)).join();
    });
    if (serverZone === undefined) delete process.env.TZ; else process.env.TZ = serverZone;
    check("3 and 10 days on, same time of day, moved into 10am–7pm, across a clock change", times[0] ===
      "2026-06-04 14:00,2026-06-11 14:00,2026-06-04 18:00,2026-06-11 18:00,2027-03-15 10:00,2027-03-22 10:00", times[0]);
    check("whatever zone the server is in", new Set(times).size === 1);
    check("valid to the end of its last day there", !isExpired("2026-06-04", TZ, new Date("2026-06-05T03:59:00Z")) && isExpired("2026-06-04", TZ, new Date("2026-06-05T04:01:00Z")) && !isExpired(null, TZ));

    const t = await business(base), other = await business(`${base}-other`);
    const a = await person(t.id), theirs = await person(other.id);
    const record = (who: { contact: { id: string }; lead?: { id: string } }, o: Partial<Parameters<typeof recordQuote>[1]> = {}, tenantId = t.id, now = SENT) =>
      recordQuote(tenantId, { id: randomUUID(), contactId: who.contact.id, leadId: who.lead?.id, ...fields, ...o }, "test", now);

    console.log("\nRecording");
    const id = randomUUID();
    const twice = await Promise.all([record(a, { id }), record(a, { id })]);
    check("a double click records one quote", twice.every((r) => r.ok) && (await db.query.quotes.findMany({ where: eq(quotes.tenantId, t.id) })).length === 1);
    const q = (await reload(id))!;
    check("to the penny, as sent, in the business's currency", q.amount === "1234.50" && q.currency === "USD" && q.status === "sent" && q.sentAt.getTime() === SENT.getTime() && q.decidedAt === null);
    check("two follow-ups queued, once", (await jobsOf(id)).map((j) => inZone(j.runAt)).join() === "2026-06-04 14:00,2026-06-11 14:00");
    check("the same form with something else in it is refused, not lost quietly", !(await record(a, { id, amount: "5" })).ok);
    check("no lead is fine", (await record({ contact: (await person(t.id)).contact })).ok);
    for (const [why, bad] of Object.entries({
      "no service": { service: "  " }, "no such date": { validUntil: "2026-02-30" }, "expired before it was sent": { validUntil: "2026-05-31" },
      "sent in the future": { sentAt: "2026-06-02T09:00" }, "a malformed customer": { contactId: "x" }, "a malformed time": { sentAt: "yesterday" },
    })) check(`refused: ${why}`, !(await record(a, bad)).ok);
    const old = await record(await person(t.id), { sentAt: "2026-05-27T09:15" });
    check("the sent time is read on the business's clock", old.ok && old.value!.sentAt.toISOString() === "2026-05-27T13:15:00.000Z");
    check("a quote sent five days ago gets only the follow-up still to come", old.ok && (await jobsOf(old.value!.id)).map((j) => j.payload.step).join() === "2");

    console.log("\nOther tenants");
    check("their customer is refused", !(await record(theirs)).ok && !(await record({ contact: theirs.contact })).ok);
    check("their lead is refused, for our customer", !(await record({ contact: a.contact, lead: theirs.lead })).ok);
    check("another of our customers' leads is refused", !(await record({ contact: a.contact, lead: (await person(t.id)).lead })).ok);
    check("they can't edit it", !(await editQuote(other.id, id, { ...fields, amount: "1" }, "test", SENT)).ok);
    check("or decide it", !(await decideQuote(other.id, id, "accepted", "test")).ok && (await reload(id))!.status === "sent");
    check("or record over its id", !(await record(theirs, { id }, other.id)).ok);
    check("or send its follow-up", "skipped" in (await sendQuoteFollowUp((await jobsOf(id))[0].payload, other.id, DAY3)));
    check("or see it", (await quoteBoard(other, TZ, DAY3)).open.length === 0 && !(await quoteBoard(other, TZ, DAY3)).customers.some((c) => c.value.startsWith(a.contact.id)));

    console.log("\nEditing");
    const ed = (await record(await person(t.id))).value!;
    const edited = await editQuote(t.id, ed.id, { service: "Patio", amount: "99.90", sentAt: "2026-06-01T14:00", validUntil: "2026-06-30", note: "two visits" }, "test", SENT);
    check("everything but the customer can change", edited.ok && edited.value!.amount === "99.90" && edited.value!.validUntil === "2026-06-30" && edited.value!.note === "two visits");
    check("the same sent time leaves the follow-ups alone", (await jobsOf(ed.id)).map((j) => inZone(j.runAt)).join() === "2026-06-04 14:00,2026-06-11 14:00");
    const stale = (await jobsOf(ed.id))[0].payload;
    await editQuote(t.id, ed.id, { ...fields, sentAt: "2026-05-31T12:00" }, "test", SENT);
    check("a new sent time moves both, and adds none", (await jobsOf(ed.id)).map((j) => inZone(j.runAt)).join() === "2026-06-03 12:00,2026-06-10 12:00");

    console.log("\nAccepted and declined");
    const clicks = await Promise.all([decideQuote(t.id, id, "accepted", "test"), decideQuote(t.id, id, "accepted", "test"), decideQuote(t.id, id, "declined", "test")]);
    const decided = (await reload(id))!, lead = (await db.query.leads.findFirst({ where: eq(leads.id, a.lead.id) }))!;
    check("three clicks at once decide it once", clicks.filter((c) => c.ok).length === 1 && Boolean(decided.decidedAt));
    check("and log it once", (await db.query.events.findMany({ where: and(eq(events.tenantId, t.id), like(events.type, "quote_%")) })).filter((e) => /accepted|declined/.test(e.type)).length === 1);
    check("the lead's value follows an acceptance", decided.status === "accepted" ? lead.estimatedValue === "1234.50" : lead.estimatedValue === null, `${decided.status} ${lead.estimatedValue}`);
    check("the lead is not marked won", lead.status === "new");
    check("a decided quote can't be edited or changed", !(await editQuote(t.id, id, { ...fields, amount: "1" }, "test", SENT)).ok && !(await decideQuote(t.id, id, "declined", "test")).ok);
    const yes = await person(t.id), yesQ = (await record(yes)).value!;
    await decideQuote(t.id, yesQ.id, "accepted", "test");
    check("accepting sets the estimated value exactly", (await db.query.leads.findFirst({ where: eq(leads.id, yes.lead.id) }))?.estimatedValue === "1234.50");
    const no = await person(t.id), noQ = (await record(no)).value!;
    await decideQuote(t.id, noQ.id, "declined", "test");
    check("declining leaves the lead alone", (await db.query.leads.findFirst({ where: eq(leads.id, no.lead.id) }))?.estimatedValue === null);

    console.log("\nFollowing up");
    const run = async (quoteId: string, step = 1, now = step === 1 ? DAY3 : DAY10) => {
      const job = (await jobsOf(quoteId)).find((j) => j.payload.step === step)!;
      return sendQuoteFollowUp(job.payload, t.id, now);
    };
    const first = await person(t.id), fq = (await record(first)).value!;
    const off = await run(fq.id);
    check("off until the owner turns them on", "skipped" in off && off.skipped === "quote follow-ups are off" && sent.length === 0, JSON.stringify(off));
    await setQuoteFollowUps(t.id, true);
    check("the switch is this business's only", (await getDashboard(base))?.quotes.followUps === true && (await getDashboard(`${base}-other`))?.quotes.followUps === false);
    check("the worker knows the job", typeof HANDLERS.quote_follow_up === "function");
    const night = await run(fq.id, 1, new Date("2026-06-05T00:30:00Z"));
    check("at 8:30pm it waits until 10am", "deferredTo" in night && night.deferredTo === "2026-06-05T14:00:00.000Z" && sent.length === 0, JSON.stringify(night));
    const racing = await Promise.all([run(fq.id), run(fq.id), run(fq.id)]);
    check("three workers at once send one", racing.filter((r) => "sent" in r && r.sent).length === 1 && sent.length === 1, JSON.stringify(racing));
    const later = await sendQuoteFollowUp((await jobsOf(fq.id))[0].payload, t.id, new Date("2026-06-05T14:00:00Z"));
    check("and the one that was waiting for morning stands down", "skipped" in later && later.skipped === "already sent" && sent.length === 1);
    check("it says only the business, the service and the amount", sent[0].body ===
      "Hi, it's Quote Test. Just checking you got our quote for garden redesign ($1,234.50). If you have any questions, or you'd like to go ahead, just reply here. Reply STOP to opt out.", sent[0].body);
    check("it is treated as marketing, not as a service message", sent[0].meta?.initiated === true && sent[0].meta.transactional === false);
    const second = await run(fq.id, 2);
    check("the second goes a week later, and is different", "sent" in second && second.sent && sent.length === 2 && sent[1].body !== sent[0].body, sent[1]?.body);
    check("there is no third", (await jobsOf(fq.id)).filter((j) => j.payload.step === 3).length === 0);

    const cr = (await record(await person(t.id))).value!;
    sent.length = 0; crash = true;
    const died = await run(cr.id).then(() => false, () => true);
    crash = false;
    const retry = await run(cr.id);
    check("a crash after the send is not followed by another send", died && "skipped" in retry && retry.skipped === "already sent" && sent.length === 1);

    const both = await person(t.id);
    const [o1, o2] = [(await record(both)).value!, (await record(both, { service: "Patio" })).value!];
    sent.length = 0;
    await Promise.all([run(o1.id), run(o2.id)]);
    check("two quotes to one person: one message, not two", sent.length === 1);

    const mail = (await record(await person(t.id, { smsConsent: false, emailConsent: true, primaryEmail: "pat@example.com" }))).value!;
    sent.length = 0;
    await run(mail.id);
    check("agreed to email but not texts: an email", sent.length === 1 && sent[0].channel === "email" && sent[0].meta?.subject === "Your quote for garden redesign — Quote Test" && sent[0].body.endsWith("reply \"unsubscribe\"."));

    console.log("\nWhy it stops");
    const inbound = (phone: string, body: string, at = new Date("2026-06-02T15:00:00Z")) =>
      handleInbound({ tenantId: t.id, channel: "sms", externalId: randomUUID(), externalThreadId: null, from: { channel: "sms", externalId: phone }, body, receivedAt: at });
    type Who = Awaited<ReturnType<typeof person>>;
    const stops: [string, string, (who: Who, q: typeof quotes.$inferSelect) => Promise<unknown>, Partial<typeof contacts.$inferInsert>?][] = [
      ["a reply", "in touch since", (w) => inbound(w.contact.primaryPhone!, "Thanks, let me think about it")],
      ["a reply on another channel", "in touch since", async (w) => {
        const [c] = await db.insert(conversations).values({ tenantId: t.id, contactId: w.contact.id, channel: "webchat" }).returning();
        await db.insert(messages).values({ tenantId: t.id, conversationId: c.id, direction: "inbound", channel: "webchat", authorType: "contact", body: "hi", createdAt: new Date("2026-06-03T12:00:00Z") });
      }],
      ["a phone call", "in touch since", (w) => db.insert(calls).values({ tenantId: t.id, direction: "inbound", providerCallId: randomUUID(), fromNumber: w.contact.primaryPhone!, toNumber: "+16175550000" })],
      ["accepted", "was accepted", (_w, x) => decideQuote(t.id, x.id, "accepted", "test")],
      ["declined", "was declined", (_w, x) => decideQuote(t.id, x.id, "declined", "test")],
      ["STOP", "do-not-contact", (w) => inbound(w.contact.primaryPhone!, "STOP")],
      ["no consent", "consent", async () => undefined, { smsConsent: false }],
      ["consent withdrawn", "consent", (w) => db.update(contacts).set({ smsConsent: false }).where(eq(contacts.id, w.contact.id))],
      ["nothing to reach them on", "no phone number", async () => undefined, { primaryPhone: null }],
      ["expired", "has expired", (_w, x) => editQuote(t.id, x.id, { ...fields, sentAt: "2026-06-01T14:00", validUntil: "2026-06-03" }, "test", SENT)],
      ["a booking made since", "have a booking", (w) => db.insert(appointments).values({ tenantId: t.id, contactId: w.contact.id, service: "Visit", startsAt: SENT, endsAt: SENT })],
      ["a booking still to come", "have a booking", (w) => db.insert(appointments).values({ tenantId: t.id, contactId: w.contact.id, service: "Visit", startsAt: new Date("2026-06-20T15:00:00Z"), endsAt: new Date("2026-06-20T16:00:00Z"), createdAt: new Date("2026-05-01T12:00:00Z") })],
      ["the lead was lost", "lead is lost", (w) => db.update(leads).set({ status: "lost" }).where(eq(leads.id, w.lead.id))],
      ["a person took over the conversation", "taken over", (w) => db.insert(conversations).values({ tenantId: t.id, contactId: w.contact.id, channel: "sms", aiPaused: true })],
      ["the follow-ups were turned off", "are off", () => setQuoteFollowUps(t.id, false)],
    ];
    for (const [label, want, happen, who] of stops) {
      const w = await person(t.id, who), x = (await record(w)).value!;
      await happen(w, x);
      sent.length = 0;
      const r = [await run(x.id, 1), await run(x.id, 2)];
      check(`${label}: neither goes`, r.every((o) => "skipped" in o && o.skipped.includes(want)) && sent.length === 0, JSON.stringify(r[0]));
      await setQuoteFollowUps(t.id, true);
    }
    const talked = await person(t.id);
    await inbound(talked.contact.primaryPhone!, "How much for the garden?", new Date("2026-06-01T17:00:00Z"));
    const cancelled = await db.insert(appointments).values({ tenantId: t.id, contactId: talked.contact.id, service: "Visit", status: "cancelled", startsAt: DAY10, endsAt: DAY10 }).returning();
    const askedFirst = (await record(talked)).value!;
    sent.length = 0;
    const fine = await run(askedFirst.id);
    check("what they said before the quote, or a cancelled booking, doesn't stop it", cancelled.length === 1 && "sent" in fine && fine.sent && sent.length === 1, JSON.stringify(fine));
    const moved = await sendQuoteFollowUp(stale, t.id, DAY3);
    check("a job for a sent date since changed stands down", "skipped" in moved && moved.skipped === "the sent date was changed");
    const lateQ = (await record(await person(t.id))).value!;
    const late = await run(lateQ.id, 1, new Date("2026-06-07T18:00:00Z"));
    check("three days late is dropped, so a stopped worker can't send both at once", "skipped" in late && late.skipped === "too late to be useful");

    console.log("\nThe price guardrail");
    const shape = { service: "Garden redesign", amount: "1234.50", currency: "USD" };
    const texts = [1, 2].flatMap((s) => ["USD", "CAD", "GBP"].map((currency) => ({ text: followUpText(s, "sms", t, { ...shape, currency }), facts: formatAmount("1234.50", currency) })));
    check("both messages pass it in every currency", texts.every((x) => screenOutbound(x.text, { priceFloor: 100, priceCeiling: 5000 }, x).allow));
    check("any other figure would not", !screenOutbound(texts[0].text, {}, { facts: "$1,234.60" }).allow);
    await db.update(tenants).set({ settings: { businessName: "Quote Test", priceCeiling: 1000, quoteFollowUps: true } as TenantSettings }).where(eq(tenants.id, t.id));
    const held = async () => {
      const w = await person(t.id), x = (await record(w)).value!;
      const r = await run(x.id);
      const draft = (await db.query.messages.findMany({ where: and(eq(messages.tenantId, t.id), eq(messages.status, "held_for_review")) })).find((m) => m.meta.quoteId === x.id)!;
      return { w, x, r, draft };
    };
    sent.length = 0;
    const big = await held();
    check("above the business's range it waits for the owner instead", "held" in big.r && Boolean(big.draft) && sent.length === 0, JSON.stringify(big.r));
    const nightly = await claimHeldFollowUp(big.draft, new Date("2026-06-05T02:00:00Z"));
    check("approving it at night is refused", !nightly.ok && nightly.reason.includes("10am"));
    const approvals = await Promise.all([claimHeldFollowUp(big.draft, DAY3), claimHeldFollowUp(big.draft, DAY3)]);
    check("approving it twice lets one through", approvals.filter((r) => r.ok).length === 1);
    const changed = await held();
    await editQuote(t.id, changed.x.id, { ...fields, amount: "1100", sentAt: "2026-06-01T14:00" }, "test", DAY3);
    const wrong = await claimHeldFollowUp(changed.draft, DAY3);
    check("a draft with the old amount can't be approved", !wrong.ok && wrong.reason.includes("changed"), JSON.stringify(wrong));
    const gone = await held();
    await inbound(gone.w.contact.primaryPhone!, "STOP", new Date("2026-06-05T15:00:00Z"));
    sent.length = 0;
    const res = await inbox(new Request("http://localhost/api/inbox", { method: "POST", body: JSON.stringify({ action: "approve_draft", messageId: gone.draft.id }) }));
    const after = await db.query.messages.findFirst({ where: eq(messages.id, gone.draft.id) });
    check("approving in the inbox after a STOP sends nothing, and says why", res.status === 409 && sent.length === 0 && after?.status === "held_for_review" && String(after.meta.holdReason).startsWith("not sent:"), String(after?.meta.holdReason));

    console.log("\nOn the dashboard");
    const d = await business(`${base}-board`, { currency: "GBP" }), dp = await person(d.id);
    await record(dp, { service: "Newer", sentAt: "2026-06-03T23:30" }, d.id, DAY3);
    const older = (await record(dp, { service: "Older", validUntil: "2026-06-03" }, d.id)).value!;
    const shut = (await record(dp, { service: "Decided" }, d.id)).value!;
    await decideQuote(d.id, shut.id, "declined", "test");
    const board = await quoteBoard(d, TZ, DAY3);
    check("open quotes only, longest wait first, expired ones included", board.open.map((x) => x.service).join() === "Older,Newer", board.open.map((x) => x.service).join());
    check("age in days on the calendar, currency, expiry", board.open[0].ageDays === 3 && board.open[1].ageDays === 1 && board.open[0].currency === "GBP" && board.open[0].expired && !board.open[1].expired);
    check("expired is worked out, not stored", (await reload(older.id))!.status === "sent");

    console.log("\nErasure");
    const er = await person(t.id), eq1 = (await record(er)).value!;
    const payload = (await jobsOf(eq1.id))[0].payload;
    check("the job holds ids only", !JSON.stringify(payload).includes(er.contact.primaryPhone!) && !/garden|1234/i.test(JSON.stringify(payload)));
    await eraseContact(t.id, er.contact.id, "test");
    check("their quotes go with them", !(await reload(eq1.id)));
    sent.length = 0;
    const ghost = await sendQuoteFollowUp(payload, t.id, DAY3);
    check("and the follow-up finds nothing to send", "skipped" in ghost && ghost.skipped === "the quote is gone" && sent.length === 0);
    await db.delete(leads).where(eq(leads.id, yes.lead.id));
    check("deleting only the lead keeps the quote", (await reload(yesQ.id))?.leadId === null);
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
