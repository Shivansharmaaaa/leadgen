import { and, eq, inArray } from "drizzle-orm";
import { db, appointments, contacts, conversations } from "@/server/db";
import { canInitiateOutbound } from "@/server/core/guardrails";
import { whoNeedsYou } from "@/server/queries/dashboard";
import { forInNotes } from "./booked-for";

/**
 * Past customers who are later than usual for their next visit.
 *
 * "Usual" is only ever measured, never assumed: first from that customer's own
 * visits, else from how often this business's other customers come back for the
 * same thing. With neither, nobody is listed. It reads and ranks; it sends nothing.
 */
export type DueBack = {
  contactId: string; name: string | null; phone: string | null; email: string | null;
  /** Who the visits were for, when not the customer: "Leo", "daughter". */
  who: string | null;
  service: string; lastVisit: Date; visits: number;
  usualDays: number; daysSince: number; daysLate: number;
  basis: "theirs" | "others";
  contactableVia: ("sms" | "email" | "human_call")[];
};
export type DueBackReport = {
  due: DueBack[];
  /** Past visits it had to work from. */
  visits: number;
  /** Late, but not listed, and why. */
  leftOut: { askedNotTo: number; waitingForYou: number; longGone: number };
};

const DAY = 86400_000;
/** Two bookings this close are one job done in parts. */
const SAME_JOB_DAYS = 3;
/** Someone whose longest gap is this many times their shortest has no usual gap. */
const STEADY = 3;
/** Before other customers are a guide: this many must repeat, and this share of everyone who had it. Otherwise it's mostly a one-off. */
const MIN_REPEATERS = 5, MIN_REPEAT_SHARE = 0.3;
/** Late means past the usual gap by a fifth, and by at least this many days. */
const LATE_BY = 1.2, MIN_DAYS_LATE = 5;
/** Past this many usual gaps they have probably gone elsewhere, but never sooner than this many days: a weekly pupil can miss a month. */
const GONE_AFTER = 4, GONE_MIN_DAYS = 90;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

type Visit = { at: Date; service: string };
/** Days between separate jobs, oldest first. */
function gaps(visits: Visit[]): number[] {
  const out: number[] = [];
  let last = visits[0].at.getTime();
  for (const v of visits.slice(1)) {
    const days = (v.at.getTime() - last) / DAY;
    if (days > SAME_JOB_DAYS) out.push(days);
    last = v.at.getTime();
  }
  return out;
}

export async function dueBack(tenantId: string, now = new Date()): Promise<DueBackReport> {
  const [rows, people, unanswered] = await Promise.all([
    // A past booking nobody marked either way counts as made: most owners never mark them.
    db.select({ contactId: appointments.contactId, service: appointments.service, notes: appointments.notes, startsAt: appointments.startsAt, endsAt: appointments.endsAt, status: appointments.status })
      .from(appointments)
      .where(and(eq(appointments.tenantId, tenantId), inArray(appointments.status, ["pending", "confirmed", "completed"])))
      .orderBy(appointments.startsAt),
    db.query.contacts.findMany({ where: eq(contacts.tenantId, tenantId) }),
    whoNeedsYou(tenantId),
  ]);
  const open = [...unanswered.people, ...unanswered.held].map((w) => w.conversationId);
  const waiting = open.length ? await db.select({ contactId: conversations.contactId }).from(conversations)
    .where(and(eq(conversations.tenantId, tenantId), inArray(conversations.id, open))) : [];
  const byId = new Map(people.map((p) => [p.id, p])), needsYou = new Set(waiting.map((w) => w.contactId));

  const upcoming = new Set<string>(), series = new Map<string, { contactId: string; who: string | null; visits: Visit[] }>();
  const latest = new Map<string, Date>();
  let visits = 0;
  for (const a of rows) {
    if (a.endsAt > now && a.status !== "completed") { upcoming.add(a.contactId); continue; }
    if (a.status === "pending") continue; // Never confirmed, so not a visit.
    visits++;
    const who = forInNotes(a.notes), person = `${a.contactId}|${who?.toLowerCase() ?? ""}`;
    const key = `${person}|${a.service.trim().toLowerCase()}`;
    const s = series.get(key) ?? { contactId: a.contactId, who, visits: [] };
    s.visits.push({ at: a.startsAt, service: a.service });
    series.set(key, s);
    latest.set(person, a.startsAt); // Rows are oldest first.
  }

  // How often this business's customers come back for each thing.
  const services = new Map<string, { people: number; usual: number[] }>();
  for (const s of series.values()) {
    const key = s.visits[0].service.trim().toLowerCase(), g = gaps(s.visits);
    const t = services.get(key) ?? { people: 0, usual: [] };
    t.people++;
    if (g.length) t.usual.push(median(g));
    services.set(key, t);
  }

  const found = new Map<string, DueBack>(), leftOut = { askedNotTo: 0, waitingForYou: 0, longGone: 0 };
  for (const s of series.values()) {
    const contact = byId.get(s.contactId);
    if (!contact || contact.tags.includes("ai_caller") || upcoming.has(s.contactId)) continue;
    const own = gaps(s.visits), all = services.get(s.visits[0].service.trim().toLowerCase())!;
    let usual: number, basis: DueBack["basis"];
    if (own.length >= 2) {
      if (Math.max(...own) > STEADY * Math.min(...own)) continue;
      usual = median(own); basis = "theirs";
    } else if (all.usual.length >= MIN_REPEATERS && all.usual.length / all.people >= MIN_REPEAT_SHARE) {
      usual = median(all.usual); basis = "others";
    } else continue;

    // Counted from their last visit for anything: someone in last week isn't late.
    const person = `${s.contactId}|${s.who?.toLowerCase() ?? ""}`, last = latest.get(person)!;
    const since = (now.getTime() - last.getTime()) / DAY;
    if (since < usual * LATE_BY || since - usual < MIN_DAYS_LATE) continue;
    const row: DueBack = {
      contactId: contact.id, name: contact.displayName, phone: contact.primaryPhone, email: contact.primaryEmail,
      who: s.who, service: s.visits.at(-1)!.service, lastVisit: last, visits: s.visits.length,
      usualDays: Math.round(usual), daysSince: Math.floor(since), daysLate: Math.floor(since - usual), basis, contactableVia: [],
    };
    const before = found.get(person);
    // One line a person: what they come for most.
    if (!before || row.visits > before.visits) found.set(person, row);
  }

  const due: DueBack[] = [];
  for (const row of found.values()) {
    const contact = byId.get(row.contactId)!;
    if (contact.doNotContact) { leftOut.askedNotTo++; continue; }
    if (needsYou.has(row.contactId)) { leftOut.waitingForYou++; continue; }
    if (row.daysSince > Math.max(row.usualDays * GONE_AFTER, GONE_MIN_DAYS)) { leftOut.longGone++; continue; }
    if (contact.primaryPhone) row.contactableVia.push("human_call");
    if (contact.primaryPhone && canInitiateOutbound("sms", contact).ok) row.contactableVia.push("sms");
    if (contact.primaryEmail && canInitiateOutbound("email", contact).ok) row.contactableVia.push("email");
    due.push(row);
  }
  // Surest first: their own pattern, then how long they have kept it up.
  due.sort((a, b) => Number(b.basis === "theirs") - Number(a.basis === "theirs") || b.visits - a.visits || b.daysLate - a.daysLate);
  return { due, visits, leftOut };
}
