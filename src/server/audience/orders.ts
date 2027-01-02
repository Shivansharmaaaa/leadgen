import { createHash } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { contactIdentities, contacts, db, events, suppressions } from "@/server/db";
import { resolveContact } from "@/server/core/identity";
import { normalizeEmail, normalizePhone } from "@/server/core/phone";
import { identifierHash } from "@/server/core/suppression";
import { csvRows } from "@/server/marketing/sources";
import type { Result } from "@/server/settings";
import { isDate } from "./store";

/**
 * An online shop's orders, from a file the owner exports, for "Ready to buy now".
 *
 * Each order is one event on its contact, so erasing the person deletes their
 * orders with them. The event's id is worked out from the order, so the database
 * itself refuses a second copy, and a later file updates a refund in place. Its
 * time is when the order was placed, not when the file was read.
 *
 * A file is not evidence of consent: this never reads or writes it.
 */
export const ORDER = "shop_order";
export const MAX_BYTES = 5_000_000;
const MAX_ORDERS = 5000;
export const ORDERS_HEADER = "email,name,order date,items,total,status";

/** "left" is a checkout that was never finished; "off" is an order that was undone. */
export type OrderState = "bought" | "left" | "off";
export type Order = { key: string; email: string | null; phone: string | null; name: string | null; at: Date; items: string; total: number | null; state: OrderState };

const STATES: [OrderState, RegExp][] = [
  ["left", /^(?:abandoned|unfinished|incomplete|not completed)(?: (?:checkout|cart))?$/],
  ["off", /^(?:refunded|cancell?ed|voided|expired|failed|returned|declined)$/],
  ["bought", /^(?:|paid|partially (?:paid|refunded|fulfilled)|authorized|pending|unpaid|processing|open|on hold|fulfilled|unfulfilled|shipped|delivered|completed?|closed)$/],
];

/** Plain text only: no markup, and nothing a spreadsheet would run as a formula. */
const clean = (s: string, max: number) => s.replace(/[<>\p{Cc}]+/gu, " ").replace(/\s+/g, " ").replace(/^[\s=+\-@]+/, "").trim().slice(0, max);

function readDate(raw: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?) ?(Z|UTC|[+-]\d{2}:?\d{2})?)?$/.exec(raw);
  if (!m || !isDate(m[1])) return null;
  const zone = !m[3] || m[3] === "UTC" ? "Z" : m[3].replace(/^(.\d\d)(\d\d)$/, "$1:$2");
  // Midday, so a date without a time is the same day across the US, Canada and the UK.
  const at = new Date(`${m[1]}T${m[2] ?? "12:00"}${zone}`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** Shopify's order export or the plain format. Good rows are kept, and each bad one is named by its line. */
export function parseOrders(text: string, country: string, now = new Date()): Result<{ orders: Order[]; problems: string[] }> {
  let rows: ReturnType<typeof csvRows>;
  try { rows = csvRows(text); } catch (err) { return { ok: false, error: (err as Error).message }; }
  const head = (rows[0]?.cells ?? []).map((h) => h.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/_/g, " "));
  const shopify = head.includes("lineitem name") && head.includes("created at");
  const date = shopify ? "created at" : ["order date", "date"].find((h) => head.includes(h));
  if (!date || !(head.includes("email") || head.includes("phone"))) {
    return { ok: false, error: `The first line must name the columns. Use Shopify's order export, or: ${ORDERS_HEADER}. A phone column can replace email.` };
  }

  const orders = new Map<string, Order>(), problems: string[] = [];
  /** Orders by number, because Shopify gives every further item its own line. Null is one already reported. */
  const numbered = new Map<string, Order | null>();
  for (const { line, cells } of rows.slice(1)) {
    // Shopify's export has two Phone columns, so take the first that is filled in.
    const get = (...names: string[]) => { for (const n of names) for (const [i, h] of head.entries()) if (h === n && cells[i]?.trim()) return cells[i].trim(); return ""; };
    const number = shopify ? get("name") : get("order", "order number", "order id");
    const item = clean(shopify ? get("lineitem name") : get("items", "item"), 120);
    const rawEmail = get("email"), email = normalizeEmail(rawEmail);
    const before = number ? numbered.get(number) : undefined;
    if (before === null) continue;
    if (before && (!rawEmail || email === before.email)) {
      if (item && !before.items.includes(item)) before.items = [before.items, item].filter(Boolean).join(", ").slice(0, 200);
      continue;
    }
    const bad = (why: string) => { problems.push(`Line ${line}: ${why}`); if (number && !before) numbered.set(number, null); };
    if (before) { bad("this order number was already used for someone else."); continue; }

    // Never the delivery phone: a present goes to somebody who didn't buy.
    const phone = normalizePhone(get("phone", "billing phone").replace(/^'/, ""), country);
    if (!email && !phone) { bad(rawEmail ? "the email address isn't valid." : "no email or phone, so there is nobody to match."); continue; }
    const at = readDate(get(date));
    if (!at || at.getUTCFullYear() < 2000) { bad("the date must look like 2027-01-31."); continue; }
    if (at.getTime() > now.getTime() + 86400_000) { bad("the date is in the future."); continue; }
    const amount = get("total").replace(/[$£€\s]/g, "");
    if (amount && !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(amount)) { bad("the total must look like 45.00."); continue; }
    const status = (shopify ? (get("cancelled at") && "cancelled") || get("financial status") : get("status")).toLowerCase().replace(/[_-]/g, " ");
    const state = STATES.find(([, words]) => words.test(status))?.[0];
    if (!state) { bad("the status isn't one Leadgen knows. Use paid, refunded, cancelled or abandoned."); continue; }

    const total = amount ? Number(amount.replace(/,/g, "")) : null;
    // Without an order number, the same person, day, items and total is the same order.
    const key = JSON.stringify([email ?? phone, ...(number ? [number] : [at.toISOString(), item, total])]);
    const order: Order = { key, email, phone, name: clean(shopify ? get("billing name") : get("name"), 80) || null, at, items: item, total, state };
    orders.set(key, order);
    if (number) numbered.set(number, order);
  }
  if (orders.size > MAX_ORDERS) return { ok: false, error: `${MAX_ORDERS.toLocaleString("en-US")} orders at most in one go. Export a shorter period and add the files one by one.` };
  return { ok: true, value: { orders: [...orders.values()], problems } };
}

export type Imported = { added: number; known: number; people: number; leftOut: number; problems: string[] };

export async function importOrders(tenantId: string, country: string, text: string, now = new Date()): Promise<Result<Imported>> {
  if (Buffer.byteLength(text) > MAX_BYTES) return { ok: false, error: "That file is over 5 MB. Export a shorter period and add the files one by one." };
  const parsed = parseOrders(text, country, now);
  if (!parsed.ok) return parsed;
  const { orders, problems } = parsed.value!;
  const none = { added: 0, known: 0, people: 0, leftOut: 0, problems };
  if (!orders.length) return problems.length ? { ok: true, value: none } : { ok: false, error: "There are no orders in that file." };

  const buyers = new Map<string, Order[]>();
  for (const o of orders) { const who = (o.email ?? o.phone)!; buyers.set(who, [...(buyers.get(who) ?? []), o]); }

  return db.transaction(async (tx): Promise<Result<Imported>> => {
    // Two imports at once could each create the same new customer.
    const [{ free }] = await tx.execute<{ free: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext(${`${ORDER}:${tenantId}`})) as free`);
    if (!free) return { ok: false, error: "Another import is still running. Try again in a minute." };

    const ids = [...new Set(orders.flatMap((o) => [o.email, o.phone]).filter((v) => v !== null))];
    const hashes = new Map(ids.map((id) => [identifierHash(tenantId, id), id]));
    const [erased, direct, linked] = await Promise.all([
      db.select({ hash: suppressions.identifierHash }).from(suppressions).where(and(eq(suppressions.tenantId, tenantId), inArray(suppressions.identifierHash, [...hashes.keys()]))),
      db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), or(inArray(sql`lower(${contacts.primaryEmail})`, ids), inArray(contacts.primaryPhone, ids)))),
      db.select({ id: contactIdentities.externalId, contact: contacts }).from(contactIdentities).innerJoin(contacts, eq(contacts.id, contactIdentities.contactId))
        .where(and(eq(contactIdentities.tenantId, tenantId), eq(contacts.tenantId, tenantId), inArray(contactIdentities.externalId, ids))),
    ]);
    const owners = new Map<string, typeof contacts.$inferSelect>(), out = new Set(erased.map((e) => hashes.get(e.hash)!));
    for (const [id, contact] of [...direct.flatMap((c) => [[c.primaryEmail?.toLowerCase(), c], [c.primaryPhone, c]] as const), ...linked.map((l) => [l.id, l.contact] as const)]) {
      if (!id) continue;
      owners.set(id, contact);
      if (contact.doNotContact) out.add(id);
    }

    const rows: (typeof events.$inferInsert)[] = [], people = new Set<string>();
    let leftOut = 0;
    // shortcut: a few queries for each new customer, batch them if first imports get slow.
    for (const theirs of buyers.values()) {
      if (theirs.some((o) => (o.email && out.has(o.email)) || (o.phone && out.has(o.phone)))) { leftOut++; continue; }
      const email = theirs[0].email, name = theirs.find((o) => o.name)?.name ?? null;
      let phone = theirs.find((o) => o.phone)?.phone ?? null;
      const mine = owners.get((email ?? phone)!), theirPhone = phone ? owners.get(phone) : undefined;
      // A number that is already somebody else's stays with them: two people can share one.
      if (theirPhone && theirPhone.id !== mine?.id && (mine || theirPhone.primaryEmail)) phone = null;
      const complete = mine && (!phone || mine.primaryPhone) && (!name || mine.displayName);
      const contact = complete ? mine : await resolveContact(tenantId, { channel: email ? "email" : "sms", externalId: (email ?? phone)!, name, email, phone });
      if (contact.doNotContact) { leftOut++; continue; }
      for (const id of [email, phone]) if (id) owners.set(id, contact);
      people.add(contact.id);
      for (const o of theirs) {
        rows.push({
          id: createHash("sha256").update(`${ORDER}|${tenantId}|${o.key}`).digest("hex").slice(0, 32),
          tenantId, contactId: contact.id, type: ORDER, createdAt: o.at, payload: { state: o.state, items: o.items, total: o.total },
        });
      }
    }
    if (!rows.length) return { ok: true, value: { ...none, leftOut } };
    const saved = await tx.insert(events).values(rows).onConflictDoUpdate({
      target: events.id, set: { contactId: sql`excluded.contact_id`, createdAt: sql`excluded.created_at`, payload: sql`excluded.payload` }, setWhere: eq(events.tenantId, tenantId),
    }).returning({ added: sql<boolean>`xmax = 0` });
    const added = saved.filter((s) => s.added).length;
    return { ok: true, value: { added, known: saved.length - added, people: people.size, leftOut, problems } };
  });
}
