import { and, asc, desc, eq, gt, ne, notInArray, or, sql } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import {
  db, appointments, calls, contacts, conversations, events, jobs, leads, messages, quotes, tenants,
  type TenantSettings,
} from "@/server/db";
import { deliver } from "@/server/core/deliver";
import { canInitiateOutbound, screenOutbound } from "@/server/core/guardrails";
import { isSuppressed } from "@/server/core/suppression";
import type { Result } from "@/server/settings";
import { SEND_FROM, SEND_UNTIL, threadFor, timezoneFor } from "./campaigns";

/**
 * FEATURE 16 — quotes, and following them up.
 *
 * A quote that gets no answer is usually not a no: nobody asked. The owner
 * records the quote they sent, and two messages ask after it, three and ten
 * days later: time to read and compare, then one last nudge before it goes
 * cold. After that, silence is an answer.
 *
 * The amount is the owner's. A person enters and edits it, the AI has no tool
 * that touches it, and the messages are fixed text holding only the service,
 * that amount and the business name.
 *
 * Following up is selling, so it has the marketing rules: consent for the
 * channel, 10am to 7pm local, and how to stop. It is one switch for the whole
 * business, off until the owner turns it on: a tick box per quote would be
 * forgotten on the busy days it is for. The jobs are queued either way and ask
 * the switch when they run, like every other reason to stop.
 *
 * Nobody gets one twice. A job is claimed in the database before anything is
 * sent, so a retry after a crash finds the claim and stands down: better a
 * follow-up lost than the same one sent again.
 */

export type QuoteSettings = TenantSettings & { quoteFollowUps?: boolean };
export type Quote = typeof quotes.$inferSelect;
type Contact = typeof contacts.$inferSelect;
type Tenant = typeof tenants.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const FOLLOW_UP_DAYS = [3, 10];
const DAY = 86400_000;
/** Later than this (the worker was down), it is dropped rather than sent out of the blue. */
const TOO_LATE_MS = 2 * DAY;
/** Someone with several quotes hears about one of them at a time. */
const PER_PERSON_MS = 2 * DAY;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const currencyOf = (t: Tenant) => t.settings?.currency ?? "USD";
const followUpsOn = (t: Tenant) => (t.settings as QuoteSettings | null)?.quoteFollowUps === true;
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const businessOf = (t: Pick<Tenant, "name" | "settings">) => squash(t.settings?.businessName ?? t.name);

/* ── Money and dates ────────────────────────────────────────────────────── */

/** "$1,234.5" as "1234.50". Digits all the way through, never a float; null if it isn't plainly an amount. */
export function parseAmount(raw: string, currency: string): string | null {
  const m = raw.trim().match(/^([$£€])?\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/);
  if (!m || (m[1] && m[1] !== (currency === "GBP" ? "£" : "$"))) return null;
  const whole = m[2].replace(/,/g, "").replace(/^0+(?=\d)/, "");
  const amount = `${whole}.${(m[3] ?? "").padEnd(2, "0")}`;
  return whole.length > 10 || amount === "0.00" ? null : amount;
}

/** Pence are shown only when there are some. "narrowSymbol" is how a Canadian customer writes it: "$", not "CA$". */
export function formatAmount(amount: string, currency: string, currencyDisplay: "symbol" | "narrowSymbol" = "symbol"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency, currencyDisplay, minimumFractionDigits: amount.endsWith(".00") ? 0 : 2,
    // Twelve digits at most, which a number holds exactly.
  }).format(Number(amount));
}

const dateIn = (at: Date, tz: string) => formatInTimeZone(at, tz, "yyyy-MM-dd");
const LOCAL_MINUTE = "yyyy-MM-dd'T'HH:mm";
/** Calendar arithmetic on the date alone, so neither the server's zone nor a clock change can move it. */
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const realDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && plusDays(s, 0) === s;

/** Good to the end of its last day, where the business is. */
export const isExpired = (validUntil: string | null, tz: string, now = new Date()) => validUntil != null && dateIn(now, tz) > validUntil;

/** When each follow-up is due: the time of day it was sent, moved into sending hours. */
export function followUpTimes(sentAt: Date, tz: string): Date[] {
  const time = formatInTimeZone(sentAt, tz, "HH:mm"), hour = Number(time.slice(0, 2));
  const at = hour < SEND_FROM ? `${SEND_FROM}:00` : hour >= SEND_UNTIL ? `${SEND_UNTIL - 1}:00` : time;
  return FOLLOW_UP_DAYS.map((days) => fromZonedTime(`${plusDays(dateIn(sentAt, tz), days)}T${at}:00`, tz));
}

/** Null inside sending hours, else when they next open. */
function waitUntil(now: Date, tz: string): Date | null {
  const hour = Number(formatInTimeZone(now, tz, "H"));
  if (hour >= SEND_FROM && hour < SEND_UNTIL) return null;
  return fromZonedTime(`${plusDays(dateIn(now, tz), hour < SEND_FROM ? 0 : 1)}T${SEND_FROM}:00:00`, tz);
}

/* ── Recording and deciding, by a person ────────────────────────────────── */

export type QuoteInput = {
  service: string; amount: string;
  /** "yyyy-MM-ddTHH:mm" on the business's clock. Blank means now. */
  sentAt?: string;
  /** "yyyy-MM-dd", or blank for no end date. */
  validUntil?: string;
  note?: string;
};
type QuoteFields = Pick<Quote, "service" | "amount" | "sentAt" | "validUntil" | "note">;

function readInput(input: QuoteInput, currency: string, tz: string, now: Date): { ok: true; value: QuoteFields } | { ok: false; error: string } {
  const service = squash(input.service);
  if (!service || service.length > 100) return { ok: false, error: "Say what the quote is for, in up to 100 characters." };
  const amount = parseAmount(input.amount, currency);
  if (!amount) return { ok: false, error: `Enter the amount in ${currency} as a number, like 1250 or 1,250.50.` };
  const local = input.sentAt?.trim();
  if (local && !(/^.{10}T([01]\d|2[0-3]):[0-5]\d$/.test(local) && realDate(local.slice(0, 10)))) {
    return { ok: false, error: "Enter the date and time you sent it." };
  }
  const sentAt = local ? fromZonedTime(`${local}:00`, tz) : now;
  if (sentAt.getTime() > now.getTime() + 60_000) return { ok: false, error: "The sent date is in the future. Record a quote once you've sent it." };
  const validUntil = input.validUntil?.trim() || null;
  if (validUntil && !realDate(validUntil)) return { ok: false, error: "Enter a real date for how long it's valid." };
  if (validUntil && validUntil < dateIn(sentAt, tz)) return { ok: false, error: "It can't stop being valid before it was sent." };
  const note = input.note?.trim() || null;
  if (note && note.length > 1000) return { ok: false, error: "Keep the note under 1,000 characters." };
  return { ok: true, value: { service, amount, sentAt, validUntil, note } };
}

/**
 * One thing at a time per customer: recording, deciding, following up and
 * erasing all need this lock, so none of them acts on a stale quote.
 */
async function lockContact(tx: Tx, tenantId: string, contactId: string): Promise<Contact | undefined> {
  const [c] = await tx.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId))).for("no key update");
  return c;
}

const quoteIn = (tx: Tx | typeof db, tenantId: string, quoteId: string) =>
  tx.query.quotes.findFirst({ where: and(eq(quotes.id, quoteId), eq(quotes.tenantId, tenantId)) });

const jobKey = (quoteId: string, step: number) => `quote:${quoteId}:${step}`;
const unclaimed = sql`${jobs.payload}->>'claimedAt' is null`;

/** One job per step for the life of the quote, so an edit can never add a third message. */
async function scheduleFollowUps(tx: Tx, q: Quote, tz: string, now: Date) {
  const rows = followUpTimes(q.sentAt, tz).map((runAt, i) => ({
    tenantId: q.tenantId, type: "quote_follow_up", runAt, idempotencyKey: jobKey(q.id, i + 1),
    payload: { quoteId: q.id, contactId: q.contactId, step: i + 1, sentAt: q.sentAt.toISOString() },
  })).filter((r) => r.runAt > now);
  if (rows.length) await tx.insert(jobs).values(rows).onConflictDoNothing();
}

/** `id` comes from the form, so a double click records one quote. */
export async function recordQuote(
  tenantId: string, input: QuoteInput & { id: string; contactId: string; leadId?: string | null }, by: string, now = new Date(),
): Promise<Result<Quote>> {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return { ok: false, error: "No such business." };
  const tz = await timezoneFor(tenantId);
  const read = readInput(input, currencyOf(tenant), tz, now);
  if (!read.ok) return read;
  const leadId = input.leadId || null, fields = read.value;
  if (!UUID.test(input.contactId) || (leadId && !UUID.test(leadId))) return { ok: false, error: "Choose the customer." };
  if (!UUID.test(input.id)) return { ok: false, error: "Reload the page and try again." };

  return db.transaction(async (tx): Promise<Result<Quote>> => {
    if (!(await lockContact(tx, tenantId, input.contactId))) return { ok: false, error: "No such customer." };
    if (leadId && !(await tx.query.leads.findFirst({
      where: and(eq(leads.id, leadId), eq(leads.tenantId, tenantId), eq(leads.contactId, input.contactId)),
    }))) return { ok: false, error: "No such lead for that customer." };

    const [created] = await tx.insert(quotes).values({
      id: input.id, tenantId, contactId: input.contactId, leadId, currency: currencyOf(tenant), ...fields,
    }).onConflictDoNothing().returning();
    if (!created) {
      const first = await quoteIn(tx, tenantId, input.id);
      return first && first.contactId === input.contactId && first.leadId === leadId && first.service === fields.service && first.amount === fields.amount
        ? { ok: true, value: first }
        : { ok: false, error: "That form was already used. Reload the page and try again." };
    }
    await scheduleFollowUps(tx, created, tz, now);
    await tx.insert(events).values({ tenantId, type: "quote_recorded", contactId: created.contactId, payload: { quoteId: created.id, by } });
    return { ok: true, value: created };
  });
}

/** Change an open quote. What it says can change; who it was for can't. */
export async function editQuote(tenantId: string, quoteId: string, input: QuoteInput, by: string, now = new Date()): Promise<Result<Quote>> {
  const before = UUID.test(quoteId) ? await quoteIn(db, tenantId, quoteId) : undefined;
  if (!before) return { ok: false, error: "No such quote." };
  const tz = await timezoneFor(tenantId);
  const read = readInput(input, before.currency, tz, now);
  if (!read.ok) return read;

  return db.transaction(async (tx): Promise<Result<Quote>> => {
    await lockContact(tx, tenantId, before.contactId);
    const current = await quoteIn(tx, tenantId, quoteId);
    if (!current) return { ok: false, error: "No such quote." };
    if (current.status !== "sent") return { ok: false, error: `It is already marked ${current.status}.` };
    // The form shows minutes: saving it untouched must not count as a new sent time.
    const sameTime = !input.sentAt?.trim() || formatInTimeZone(current.sentAt, tz, LOCAL_MINUTE) === input.sentAt.trim();
    const [saved] = await tx.update(quotes).set({ ...read.value, sentAt: sameTime ? current.sentAt : read.value.sentAt })
      .where(and(eq(quotes.id, quoteId), eq(quotes.tenantId, tenantId))).returning();
    if (!sameTime) {
      // Only steps still waiting move. One that has run has had its turn.
      for (const i of FOLLOW_UP_DAYS.keys()) {
        await tx.delete(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.idempotencyKey, jobKey(quoteId, i + 1)), eq(jobs.status, "pending"), unclaimed));
      }
      await scheduleFollowUps(tx, saved, tz, now);
    }
    await tx.insert(events).values({ tenantId, type: "quote_edited", contactId: saved.contactId, payload: { quoteId, by } });
    return { ok: true, value: saved };
  });
}

/**
 * Accepted or declined, once. Accepting makes the amount the lead's estimated
 * value; whether the lead is won stays the owner's call.
 */
export async function decideQuote(tenantId: string, quoteId: string, decision: "accepted" | "declined", by: string): Promise<Result> {
  const before = UUID.test(quoteId) ? await quoteIn(db, tenantId, quoteId) : undefined;
  if (!before) return { ok: false, error: "No such quote." };
  return db.transaction(async (tx): Promise<Result> => {
    await lockContact(tx, tenantId, before.contactId);
    const now = new Date();
    const [q] = await tx.update(quotes).set({ status: decision, decidedAt: now })
      .where(and(eq(quotes.id, quoteId), eq(quotes.tenantId, tenantId), eq(quotes.status, "sent"))).returning();
    if (!q) {
      const current = await quoteIn(tx, tenantId, quoteId);
      return { ok: false, error: current ? `It is already marked ${current.status}.` : "No such quote." };
    }
    if (decision === "accepted" && q.leadId) {
      await tx.update(leads).set({ estimatedValue: q.amount, updatedAt: now }).where(and(eq(leads.id, q.leadId), eq(leads.tenantId, tenantId)));
    }
    await tx.insert(events).values({ tenantId, type: `quote_${decision}`, contactId: q.contactId, payload: { quoteId, by } });
    return { ok: true };
  });
}

/* ── Following up ───────────────────────────────────────────────────────── */

type Reach = { channel: "sms" | "email"; address: string };

/** A text if they agreed to texts, otherwise an email if they agreed to those; else why neither. */
function reachableOn(contact: Contact): Reach | string {
  let why: string | undefined;
  for (const channel of ["sms", "email"] as const) {
    const address = channel === "sms" ? contact.primaryPhone : contact.primaryEmail;
    if (!address) continue;
    const gate = canInitiateOutbound(channel, contact);
    if (gate.ok) return { channel, address };
    why ??= gate.reason;
  }
  return why ?? "no phone number or email to reach them on";
}

/** Why this quote should not be followed up, as things stand now. Null means it can be. */
async function reasonToStop(tx: Tx, q: Quote, contact: Contact, tz: string, now: Date): Promise<string | null> {
  const { tenantId, sentAt } = q;
  if (q.status !== "sent") return `the quote was ${q.status}`;
  if (isExpired(q.validUntil, tz, now)) return "the quote has expired";

  const reach = reachableOn(contact);
  if (typeof reach === "string") return reach;
  if (await isSuppressed(tenantId, [contact.primaryPhone, contact.primaryEmail])) return "they asked to be erased";

  const lead = q.leadId ? await tx.query.leads.findFirst({ where: and(eq(leads.id, q.leadId), eq(leads.tenantId, tenantId)) }) : undefined;
  if (lead && ["booked", "won", "lost"].includes(lead.status)) return `the lead is ${lead.status}`;

  // Any word from them on any channel, a phone call included.
  const [reply] = await tx.select({ id: messages.id }).from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(conversations.contactId, contact.id), eq(messages.tenantId, tenantId), eq(messages.direction, "inbound"), gt(messages.createdAt, sentAt))).limit(1);
  const call = reply ?? await tx.query.calls.findFirst({
    where: and(eq(calls.tenantId, tenantId), eq(calls.direction, "inbound"), gt(calls.createdAt, sentAt),
      or(eq(calls.contactId, contact.id), contact.primaryPhone ? eq(calls.fromNumber, contact.primaryPhone) : undefined)),
  });
  if (call) return "they have been in touch since the quote";

  // Made since the quote, or still to come.
  const booking = await tx.query.appointments.findFirst({
    where: and(eq(appointments.tenantId, tenantId), eq(appointments.contactId, contact.id), ne(appointments.status, "cancelled"),
      or(gt(appointments.createdAt, sentAt), gt(appointments.startsAt, now))),
  });
  return booking ? "they have a booking" : null;
}

type Outcome = { skipped: string } | { deferredTo: string } | { held: string } | { sent: boolean };

export async function sendQuoteFollowUp(payload: Record<string, unknown>, tenantId: string | null, now = new Date()): Promise<Outcome> {
  if (!tenantId) return { skipped: "no tenant" };
  const quoteId = String(payload.quoteId), step = Number(payload.step), key = jobKey(quoteId, step);
  const tz = await timezoneFor(tenantId);

  const go = await db.transaction(async (tx): Promise<Outcome | { tenant: Tenant; contact: Contact; q: Quote; reach: Reach }> => {
    const contact = await lockContact(tx, tenantId, String(payload.contactId));
    const tenant = await tx.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
    const q = await quoteIn(tx, tenantId, quoteId);
    if (!tenant || !contact || !q || q.contactId !== contact.id) return { skipped: "the quote is gone" };
    if (!followUpsOn(tenant)) return { skipped: "quote follow-ups are off" };
    const due = followUpTimes(q.sentAt, tz)[step - 1];
    if (!due || q.sentAt.toISOString() !== payload.sentAt) return { skipped: "the sent date was changed" };
    if (now.getTime() - due.getTime() > TOO_LATE_MS) return { skipped: "too late to be useful" };

    const stop = await reasonToStop(tx, q, contact, tz, now);
    if (stop) return { skipped: stop };
    const reach = reachableOn(contact);
    if (typeof reach === "string") return { skipped: reach };
    const thread = await tx.query.conversations.findFirst({
      where: and(eq(conversations.tenantId, tenantId), eq(conversations.contactId, contact.id), eq(conversations.channel, reach.channel)),
      orderBy: desc(conversations.lastMessageAt),
    });
    if (thread?.aiPaused) return { skipped: "a person has taken over the conversation" };

    // Picked up late: wait for the next window, and check everything again then.
    const at = waitUntil(now, tz);
    if (at) {
      await tx.insert(jobs).values({ tenantId, type: "quote_follow_up", runAt: at, payload, idempotencyKey: `${key}:${at.toISOString()}` }).onConflictDoNothing();
      return { deferredTo: at.toISOString() };
    }

    const [recent] = await tx.select({ id: jobs.id }).from(jobs).where(and(
      eq(jobs.tenantId, tenantId), eq(jobs.type, "quote_follow_up"), ne(jobs.idempotencyKey, key),
      sql`${jobs.payload}->>'contactId' = ${contact.id}`,
      sql`${jobs.payload}->>'claimedAt' > ${new Date(now.getTime() - PER_PERSON_MS).toISOString()}`,
    )).limit(1);
    if (recent) return { skipped: "they were sent another quote follow-up in the last two days" };

    const claimed = await tx.update(jobs).set({ payload: sql`${jobs.payload} || ${JSON.stringify({ claimedAt: now.toISOString() })}::jsonb` })
      .where(and(eq(jobs.tenantId, tenantId), eq(jobs.idempotencyKey, key), unclaimed)).returning({ id: jobs.id });
    return claimed.length ? { tenant, contact, q, reach } : { skipped: "already sent" };
  });
  if (!("q" in go)) return go;

  const { tenant, contact, q, reach: { channel, address } } = go;
  const business = businessOf(tenant);
  const amount = formatAmount(q.amount, q.currency, "narrowSymbol");
  const body = followUpText(step, channel, tenant, q);
  const conversationId = await threadFor(tenantId, contact.id, channel, address);
  const meta = { quoteId, quoteStep: step, ...(channel === "email" ? { subject: `Your quote for ${asSaid(q.service)} — ${business}` } : {}) };

  // The same Gate 2 as the agent's replies, and the quote's own amount is the
  // only figure it may hold. One outside the business's price range waits in
  // the inbox for a person, as the agent's would.
  const verdict = screenOutbound(body, tenant.settings ?? {}, { facts: amount });
  if (!verdict.allow) {
    const reason = verdict.holdReason ?? "held";
    await db.insert(messages).values({
      tenantId, conversationId, direction: "outbound", channel, authorType: "ai", body, status: "held_for_review",
      meta: { ...meta, holdReason: reason }, createdAt: new Date(),
    });
    await db.insert(events).values({ tenantId, type: "reply_held", conversationId, contactId: contact.id, payload: { reason, quoteId } });
    return { held: reason };
  }

  // Not marked transactional: the channel gate asks for consent again, and a STOP a moment ago wins.
  const sent = await deliver({ tenantId, conversationId, channel, to: { channel, externalId: address }, body, initiated: true, meta });
  await db.insert(events).values({ tenantId, type: "quote_follow_up", conversationId, contactId: contact.id, payload: { quoteId, step, channel, sent } });
  return { sent };
}

/** "Furnace tune-up" reads as "our quote for furnace tune-up"; "AC repair" keeps its capitals. */
const asSaid = (service: string) => service.replace(/^([A-Z])(?=[a-z])/, (c) => c.toLowerCase());

export function followUpText(step: number, channel: string, tenant: Pick<Tenant, "name" | "settings">, q: Pick<Quote, "service" | "amount" | "currency">): string {
  const business = businessOf(tenant);
  const stop = channel === "sms" ? "Reply STOP to opt out." : "If you'd rather not hear from us, just reply \"unsubscribe\".";
  const quote = `our quote for ${asSaid(q.service)} (${formatAmount(q.amount, q.currency, "narrowSymbol")})`;
  return step === 1
    ? `Hi, it's ${business}. Just checking you got ${quote}. If you have any questions, or you'd like to go ahead, just reply here. ${stop}`
    : `Hi, it's ${business}. We're checking in about ${quote}. If you'd like to go ahead, or to change anything, just reply here. If not, there's nothing you need to do. ${stop}`;
}

/**
 * The owner approves a held follow-up in the inbox. Approving is sending, so
 * the same reasons to stop are checked again, and the draft is claimed so a
 * double click sends one. When it can't go, the draft says why.
 */
export async function claimHeldFollowUp(draft: typeof messages.$inferSelect, now = new Date()): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { tenantId } = draft, quoteId = String(draft.meta.quoteId);
  const tz = await timezoneFor(tenantId);
  const before = await quoteIn(db, tenantId, quoteId);
  return db.transaction(async (tx) => {
    const tenant = await tx.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
    const contact = before && await lockContact(tx, tenantId, before.contactId);
    const q = contact && await quoteIn(tx, tenantId, quoteId);
    const reason = !tenant || !contact || !q ? "the quote is gone"
      : draft.body !== followUpText(Number(draft.meta.quoteStep), draft.channel, tenant, q) ? "the quote was changed after this was written"
      : await reasonToStop(tx, q, contact, tz, now) ?? (waitUntil(now, tz) ? "follow-ups only go out between 10am and 7pm" : null);
    const held = and(eq(messages.id, draft.id), eq(messages.status, "held_for_review"));
    if (reason) {
      await tx.update(messages).set({ meta: { ...draft.meta, holdReason: `not sent: ${reason}` } }).where(held);
      return { ok: false, reason };
    }
    const mine = await tx.update(messages).set({ status: "queued" }).where(held).returning({ id: messages.id });
    return mine.length ? { ok: true } : { ok: false, reason: "it was already sent" };
  });
}

/* ── The dashboard ──────────────────────────────────────────────────────── */

/** Open quotes, longest waiting first, and who a new one could be for. */
export async function quoteBoard(tenant: Tenant, tz: string, now = new Date()) {
  const who = { name: contacts.displayName, phone: contacts.primaryPhone, email: contacts.primaryEmail };
  const label = (c: { name: string | null; phone: string | null; email: string | null }) => c.name ?? c.phone ?? c.email ?? "(unknown)";
  const [open, people] = await Promise.all([
    db.select({ quote: quotes, ...who }).from(quotes)
      .innerJoin(contacts, and(eq(contacts.id, quotes.contactId), eq(contacts.tenantId, tenant.id)))
      .where(and(eq(quotes.tenantId, tenant.id), eq(quotes.status, "sent")))
      .orderBy(asc(quotes.sentAt)),
    // Once per open lead, or once if they have none; latest first.
    db.select({ contactId: contacts.id, leadId: leads.id, service: leads.service, ...who }).from(contacts)
      .leftJoin(leads, and(eq(leads.contactId, contacts.id), eq(leads.tenantId, tenant.id), notInArray(leads.status, ["won", "lost"])))
      .where(eq(contacts.tenantId, tenant.id))
      .orderBy(desc(sql`coalesce(${leads.updatedAt}, ${contacts.createdAt})`)).limit(300),
  ]);
  return {
    followUps: followUpsOn(tenant),
    currency: currencyOf(tenant),
    nowLocal: formatInTimeZone(now, tz, LOCAL_MINUTE),
    open: open.map(({ quote, ...c }) => ({
      ...quote, customer: label(c), expired: isExpired(quote.validUntil, tz, now),
      // Days on the calendar, so yesterday evening is "1 day" this morning.
      ageDays: Math.round((Date.parse(dateIn(now, tz)) - Date.parse(dateIn(quote.sentAt, tz))) / DAY),
      sentLocal: formatInTimeZone(quote.sentAt, tz, LOCAL_MINUTE),
    })),
    customers: people.map((p) => ({ value: `${p.contactId}:${p.leadId ?? ""}`, label: [label(p), p.service].filter(Boolean).join(" · ") })),
  };
}
