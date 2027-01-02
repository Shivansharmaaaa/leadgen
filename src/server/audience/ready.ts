import { subMonths } from "date-fns";
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { appointments, contactMemories, contacts, conversations, db, events, leads, messages, tenants } from "@/server/db";
import { canInitiateOutbound } from "@/server/core/guardrails";
import { ORDER, type OrderState } from "./orders";
import { MIN_GROUP, situationOf } from "./own";

/**
 * Which of a business's own contacts look ready to buy now, and why.
 *
 * Fast-growing firms don't guess at strangers: they watch who has already raised
 * a hand, and go to those first. The signs and their sources are in
 * docs/READY_TO_BUY.md. Everything here is read from this business's records by
 * rule. It contacts nobody and never reads another business's data.
 */
export const SIGNS = {
  unanswered: { name: "Wrote to you and got no answer", weight: 100, halfLife: 3 },
  left_checkout: { name: "Left a checkout unfinished", weight: 90, halfLife: 5 },
  missed_visit: { name: "Had a visit that didn't happen", weight: 80, halfLife: 21 },
  asked_price: { name: "Asked about price, never booked", weight: 75, halfLife: 30 },
  reorder: { name: "Due to order again", weight: 70, halfLife: 30 },
  due: { name: "Due again", weight: 60, halfLife: 90 },
  enquired: { name: "Asked, never booked", weight: 50, halfLife: 30 },
  second_order: { name: "Bought once, and it's past the usual time for a second order", weight: 50, halfLife: 30 },
  repeat_repairs: { name: "Needs repair after repair", weight: 45, halfLife: 180 },
  quiet: { name: "Regular customer who has gone quiet", weight: 40, halfLife: 60 },
  ageing: { name: "Has old equipment", weight: 30, halfLife: Infinity },
} as const;
// shortcut: weights and half-lives are judgement, learn them from outcomes once a business has enough.
export type SignId = keyof typeof SIGNS;
export type Sign = { id: SignId; at: Date; detail: string };

export type Person = {
  country: string; now: Date;
  contact: Pick<typeof contacts.$inferSelect, "displayName" | "primaryPhone" | "primaryEmail" | "smsConsent" | "emailConsent" | "doNotContact">;
  leads: { status: string; service: string | null; urgency: string | null; at: Date }[];
  visits: { service: string; status: string; at: Date }[];
  /** Threads where the customer wrote last. */
  waiting: { conversationId: string; body: string; at: Date }[];
  askedPrice: Date | null;
  equipment: { value: string; at: Date }[];
  /** From the shop's own order file. */
  orders: { state: OrderState; items: string; at: Date }[];
  /** Days from a first order to a second, for half of this shop's repeat buyers. */
  secondOrderGap: number | null;
  /** When this business last wrote to them as marketing. */
  lastCampaign: Date | null;
};

const DAY = 86400_000;
/** Work that comes round every year. "Drain cleaning" and a plain "service visit" don't. */
const YEARLY = /\b(?:maintenance|tune[- ]?ups?|mots?|annual|yearly|inspections?|(?:gutter|chimney|duct) clean(?:ing|s)?)\b|\b(?:boiler|furnace|ac|a\/c|air con\w*|heat pump|hvac|car|vehicle|full|interim) (?:service|servicing|check)\b/i;
const MACHINE = /\b(?:furnace|boiler|a\/?c|air con\w*|heat pump|water heater|condenser|system|unit|hvac)\b/i;
/** "Same-day alterations" and "24 hour boarding" are quick, not broken. */
const MENDED = /\b(?:repairs?|fix(?:ed)?|burst\w*|leak\w*|blocked|clogged|flood\w*|no (?:heat|hot water|power)|broken|breakdowns?|broke down|call[- ]?outs?)\b/i;
const OLD_YEARS = 10;
/** The end of a conversation, not a question left hanging. */
const CLOSING = /^(?:(?:ok(?:ay)?|thanks?|thank you|cheers|great|perfect|no problem|bye|goodbye|will do|see you|no|nope|got it|sounds good|you too)\b[\s,.!]*)+(?:so much|very much|then|again|for (?:your|the) help|tomorrow|later|all good|that'?s all)?[\s.!]*$/i;

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
const days = (from: Date, to: Date) => (to.getTime() - from.getTime()) / DAY;

/** When they bought, oldest first. Orders within a day of each other are one purchase. */
function purchasesOf(orders: Person["orders"]): Person["orders"] {
  const out: Person["orders"] = [];
  for (const o of orders.filter((x) => x.state === "bought").sort((a, b) => a.at.getTime() - b.at.getTime())) if (!out.length || days(out.at(-1)!.at, o.at) >= 1) out.push(o);
  return out;
}

/** Nothing until enough customers have come back for the middle one to mean something. */
export function secondOrderGap(customers: Person["orders"][]): number | null {
  const gaps = customers.map(purchasesOf).filter((p) => p.length > 1).map((p) => days(p[0].at, p[1].at));
  return gaps.length >= MIN_GROUP ? median(gaps) : null;
}

/** When a machine was put in, from what the customer or a technician said. */
export function installedYear(value: string, at: Date): number | null {
  if (!MACHINE.test(value)) return null;
  const year = Number(/\b(?:installed|fitted|put in|replaced|new|from|since|dated?)\b\D{0,15}\b((?:19|20)\d{2})\b/i.exec(value)?.[1] ?? NaN);
  const age = Number(/\b(\d{1,2})[\s-]*(?:years?|yrs?)[\s-]*old\b/i.exec(value)?.[1] ?? NaN);
  const found = Number.isNaN(year) ? at.getUTCFullYear() - age : year;
  return Number.isNaN(found) || found > at.getUTCFullYear() ? null : found;
}

export function signsOf(p: Person): Sign[] {
  const { now } = p, out: Sign[] = [];
  if (p.contact.doNotContact) return out;
  // Someone already coming back, or written to lately, doesn't need chasing. An unanswered message still does.
  const waiting = p.waiting.filter((w) => days(w.at, now) >= 1 / 96 && days(w.at, now) <= 30 && !CLOSING.test(w.body.trim())).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (waiting) out.push({ id: "unanswered", at: waiting.at, detail: `“${waiting.body.replace(/\s+/g, " ").trim().slice(0, 120)}”` });
  const coming = p.visits.some((v) => v.at > now && (v.status === "pending" || v.status === "confirmed"));
  if (coming || (p.lastCampaign && days(p.lastCampaign, now) < 14)) return out;

  const bought = purchasesOf(p.orders), latest = bought.at(-1);
  const checkout = p.orders.filter((o) => o.state === "left").sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (checkout && days(checkout.at, now) >= 1 / 24 && days(checkout.at, now) <= 30 && !p.orders.some((o) => o.state === "bought" && days(checkout.at, o.at) > -1)) {
    out.push({ id: "left_checkout", at: checkout.at, detail: checkout.items || "No items noted" });
  }
  if (latest) {
    const since = days(latest.at, now), items = latest.items || "Last order";
    const usual = bought.length >= 3 ? median(bought.slice(1).map((o, i) => days(bought[i].at, o.at))) : null;
    if (usual && usual >= 7 && since >= 0.9 * usual) {
      const detail = `${items}, usually orders every ${Math.round(usual)} days, last ${Math.round(since)} days ago`;
      if (since <= 2 * usual) out.push({ id: "reorder", at: new Date(latest.at.getTime() + usual * DAY), detail });
      else if (since <= 2 * usual + 365) out.push({ id: "quiet", at: new Date(latest.at.getTime() + 2 * usual * DAY), detail });
    } else if (bought.length === 1 && p.secondOrderGap && since > p.secondOrderGap && since <= 3 * p.secondOrderGap) {
      out.push({ id: "second_order", at: new Date(latest.at.getTime() + p.secondOrderGap * DAY), detail: `${items}, ${Math.round(since)} days ago. Half of your repeat customers were back within ${Math.max(1, Math.round(p.secondOrderGap))} days` });
    }
  }

  const past = p.visits.filter((v) => v.at <= now).sort((a, b) => a.at.getTime() - b.at.getTime());
  const done = past.filter((v) => v.status === "completed"), last = past.at(-1);
  if (last && (last.status === "no_show" || last.status === "cancelled") && days(last.at, now) <= 120) {
    out.push({ id: "missed_visit", at: last.at, detail: `${last.service}, ${last.status === "no_show" ? "nobody was there" : "cancelled"}` });
  }

  const lead = [...p.leads].sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  const open = lead && (lead.status === "new" || lead.status === "qualified") && days(lead.at, now) >= 1 && days(lead.at, now) <= 180 && !past.some((v) => v.at > lead.at) && !bought.some((o) => o.at > lead.at);
  if (open) {
    const priced = p.askedPrice && p.askedPrice >= new Date(lead.at.getTime() - DAY);
    out.push({ id: priced ? "asked_price" : "enquired", at: priced ? p.askedPrice! : lead.at, detail: lead.service ?? "No service noted" });
  }

  const yearly = done.filter((v) => YEARLY.test(v.service)).at(-1);
  const gaps = (service: string) => { const at = done.filter((v) => v.service.toLowerCase() === service.toLowerCase()).map((v) => v.at); return at.slice(1).map((d, i) => days(at[i], d)); };
  const regular = done.at(-1), rhythm = regular && gaps(regular.service).length >= 2 ? median(gaps(regular.service)) : null;
  if (yearly && days(yearly.at, now) >= 335 && days(yearly.at, now) <= 730) {
    out.push({ id: "due", at: new Date(yearly.at.getTime() + 365 * DAY), detail: `${yearly.service}, last done ${Math.round(days(yearly.at, now) / 30.4)} months ago` });
  } else if (regular && rhythm && rhythm >= 14 && days(regular.at, now) >= 0.9 * rhythm && days(regular.at, now) <= 2 * rhythm) {
    out.push({ id: "due", at: new Date(regular.at.getTime() + rhythm * DAY), detail: `${regular.service}, usually every ${Math.round(rhythm)} days` });
  }

  const repairs = done.filter((v) => MENDED.test(v.service) && situationOf(v.service, null) === "urgent" && days(v.at, now) <= 540);
  if (repairs.length >= 2) out.push({ id: "repeat_repairs", at: repairs.at(-1)!.at, detail: `${repairs.length} repairs in 18 months: worth offering a replacement` });

  const oldest = p.equipment.flatMap((e) => { const y = installedYear(e.value, e.at); return y && now.getUTCFullYear() - y >= OLD_YEARS ? [{ y, e }] : []; }).sort((a, b) => a.y - b.y)[0];
  if (oldest) out.push({ id: "ageing", at: oldest.e.at, detail: `${oldest.e.value.slice(0, 100)} (about ${now.getUTCFullYear() - oldest.y} years old)` });
  return out;
}

/** The strongest sign counts in full, and each further one adds a quarter. A sign not yet due counts as today's. */
export function strengthOf(signs: Sign[], now: Date): number {
  const each = signs.map((s) => SIGNS[s.id].weight * 0.5 ** (Math.max(0, days(s.at, now)) / SIGNS[s.id].halfLife)).sort((a, b) => b - a);
  return each.reduce((sum, v, i) => sum + (i ? v / 4 : v), 0);
}

export type Reach = { ai: ("text" | "email")[]; person: string | null };

/**
 * Who may contact them, and how. The AI writes only where the same consent the
 * sender checks is on record. It never phones: in all three countries a
 * marketing call by an AI voice needs the person's agreement first, and none is
 * recorded here.
 */
export function reachOf(p: Person): Reach {
  const c = p.contact, country = p.country === "UK" ? "GB" : p.country;
  const ai = (["sms", "email"] as const).filter((ch) => (ch === "sms" ? c.primaryPhone : c.primaryEmail) && canInitiateOutbound(ch, c).ok)
    .map((ch) => (ch === "sms" ? "text" as const : "email" as const));
  if (c.doNotContact || !c.primaryPhone) return { ai, person: null };
  const latest = (list: { at: Date }[]) => list.reduce((m, x) => (x.at <= p.now && x.at.getTime() > m ? x.at.getTime() : m), 0);
  const job = latest([...p.visits.filter((v) => v.status === "completed"), ...purchasesOf(p.orders)]), asked = latest([...p.leads, ...p.waiting]);
  // Do-not-call rules let a business ring its own customers and enquirers for a while: 18 months, and 3 (US) or 6 (Canada).
  const within = job >= subMonths(p.now, 18).getTime() || asked >= subMonths(p.now, country === "CA" ? 6 : 3).getTime();
  if (country === "GB") return { ai, person: "Check the number against TPS first, unless you are only answering them." };
  return { ai, person: within ? "You can ring them: they bought from you or asked you recently." : "Too long ago to ring without checking the do-not-call list first." };
}

export type Ready = { contactId: string; conversationId: string | null; name: string; phone: string | null; signs: Sign[]; strength: number; reach: Reach };

const PRICE = String.raw`\m(how much|price|prices|pricing|cost|costs|quote|estimate|charge)\M`;

/** Strongest first. shortcut: reads two years of one business's records and all its orders at once, page it past tens of thousands. */
export async function readyToBuy(tenantId: string, limit = 15, now = new Date()): Promise<{ people: Ready[]; total: number }> {
  const since = new Date(now.getTime() - 760 * DAY), recent = new Date(now.getTime() - 181 * DAY);
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return { people: [], total: 0 };
  const [leadRows, visits, threads, prices, memories, campaigns, orders] = await Promise.all([
    db.select({ contactId: leads.contactId, conversationId: leads.conversationId, status: leads.status, service: leads.service, urgency: leads.urgency, at: leads.createdAt })
      .from(leads).where(and(eq(leads.tenantId, tenantId), gte(leads.createdAt, recent))),
    db.select({ contactId: appointments.contactId, service: appointments.service, status: appointments.status, at: appointments.startsAt })
      .from(appointments).where(and(eq(appointments.tenantId, tenantId), gte(appointments.startsAt, since))),
    // The last message that really went either way: a held or failed reply answered nobody.
    db.selectDistinctOn([messages.conversationId], { conversationId: messages.conversationId, contactId: conversations.contactId, thread: conversations.externalThreadId, direction: messages.direction, body: messages.body, at: messages.createdAt })
      .from(messages).innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(and(eq(messages.tenantId, tenantId), gte(conversations.lastMessageAt, recent), sql`${messages.status} not in ('held_for_review', 'failed')`))
      .orderBy(messages.conversationId, sql`${messages.createdAt} desc`),
    db.select({ contactId: conversations.contactId, at: sql<string>`max(${messages.createdAt})` }).from(messages).innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(and(eq(messages.tenantId, tenantId), eq(messages.direction, "inbound"), gte(messages.createdAt, recent), sql`${messages.body} ~* ${PRICE}`)).groupBy(conversations.contactId),
    db.select({ contactId: contactMemories.contactId, value: contactMemories.value, at: contactMemories.createdAt })
      .from(contactMemories).where(and(eq(contactMemories.tenantId, tenantId), eq(contactMemories.kind, "equipment"), isNull(contactMemories.supersededAt))),
    db.select({ contactId: events.contactId, at: sql<string>`max(${events.createdAt})` }).from(events)
      .where(and(eq(events.tenantId, tenantId), eq(events.type, "campaign_message"))).groupBy(events.contactId),
    db.select({ contactId: events.contactId, at: events.createdAt, state: sql<OrderState>`${events.payload}->>'state'`, items: sql<string>`${events.payload}->>'items'` })
      .from(events).where(and(eq(events.tenantId, tenantId), eq(events.type, ORDER))),
  ]);
  // Calls made from the voice page are the owner trying it out.
  const tests = new Set(threads.filter((t) => t.thread?.startsWith("browser_")).map((t) => t.conversationId));
  const group = <T extends { contactId: string | null }>(rows: T[]) => { const m = new Map<string, T[]>(); for (const r of rows) if (r.contactId) m.set(r.contactId, [...(m.get(r.contactId) ?? []), r]); return m; };
  const by = {
    leads: group(leadRows.filter((l) => !l.conversationId || !tests.has(l.conversationId))), visits: group(visits), prices: group(prices), memories: group(memories), campaigns: group(campaigns), orders: group(orders),
    waiting: group(threads.filter((t) => t.direction === "inbound" && !tests.has(t.conversationId))),
  };
  const ids = [...new Set([...by.leads.keys(), ...by.visits.keys(), ...by.waiting.keys(), ...by.memories.keys(), ...by.orders.keys()])];
  const people = ids.length ? await db.query.contacts.findMany({ where: and(eq(contacts.tenantId, tenantId), inArray(contacts.id, ids)) }) : [];
  const gap = secondOrderGap([...by.orders.values()]);
  const date = (rows?: { at: string }[]) => (rows?.[0] ? new Date(rows[0].at) : null);

  const ready = people.flatMap((contact): Ready[] => {
    // An assistant that rang for somebody else. There is nobody to contact.
    if (contact.tags.includes("ai_caller")) return [];
    const p: Person = {
      country: tenant.country, now, contact, leads: by.leads.get(contact.id) ?? [], visits: by.visits.get(contact.id) ?? [], waiting: by.waiting.get(contact.id) ?? [],
      askedPrice: date(by.prices.get(contact.id)), equipment: by.memories.get(contact.id) ?? [], orders: by.orders.get(contact.id) ?? [], secondOrderGap: gap, lastCampaign: date(by.campaigns.get(contact.id)),
    };
    const signs = signsOf(p).sort((a, b) => strengthOf([b], now) - strengthOf([a], now));
    if (!signs.length) return [];
    return [{
      contactId: contact.id, name: contact.displayName ?? contact.primaryPhone ?? contact.primaryEmail ?? "No name yet", phone: contact.primaryPhone, signs, strength: strengthOf(signs, now), reach: reachOf(p),
      conversationId: signs[0].id === "unanswered" ? p.waiting.find((w) => w.at.getTime() === signs[0].at.getTime())?.conversationId ?? null : null,
    }];
  }).filter((r) => r.strength >= 5).sort((a, b) => b.strength - a.strength || a.name.localeCompare(b.name));
  return { people: ready.slice(0, limit), total: ready.length };
}
