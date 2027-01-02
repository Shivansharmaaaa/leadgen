import { createHash } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, events, knowledgeChunks, knowledgeDocs, knowledgeFacts, locations, messages, tenants, type TenantSettings } from "@/server/db";
import { chunkText } from "@/server/retrieval";
import { HIDDEN, longestOpening, readMinutes, tooLong, WAYS_FACT } from "@/server/core/ways";
import { AMOUNT, COUNTRIES, amountsIn, priceRange, readServices, squash, type Service, type SetupErrors } from "./onboarding";

/**
 * Changing services and prices after setup, from /settings.
 *
 * A price lives in more places than its own fact, and every one the agent
 * reads changes in the same transaction:
 *   knowledge_facts "pricing"          the price it quotes
 *   knowledge_facts "services/Offered" what it says the business does
 *   settings.priceFloor / priceCeiling the range Gate 2 lets a figure through in
 *   settings.serviceMinutes            how long each one is booked for
 *   other facts, documents and chunks  prose that repeats the old price
 * Prose can't be rewritten safely, so each passage is shown to the owner and
 * taken out unless they keep it. Nothing is cached between turns, so the next
 * reply uses what was saved.
 */

const text = (max: number) => z.string().max(max);
const EditSchema = z.object({
  /** What the owner was looking at; a save against anything else is refused. */
  version: text(64),
  rows: z.array(z.object({
    /** The saved name this row started from. Null for a new service. */
    original: text(1000).nullable(),
    name: text(1000), price: text(2000),
    /** How long it takes, as typed. Left out: as it was. */
    minutes: text(20).optional(),
  })).max(60),
  /** Passages that mention an old price and are about something else. */
  keep: z.array(text(80)).max(500),
  confirmed: z.boolean(),
});
export type PriceEdit = z.infer<typeof EditSchema>;
export type PriceRow = PriceEdit["rows"][number];

export type PriceList = { version: string; symbol: string; services: Service[] };
export type PriceChange = { kind: "added" | "changed" | "removed"; name: string; oldName?: string; was: string; now: string;
  /** Set when how long it takes changed: minutes, or "" for not set. */
  length?: { was: string; now: string } };
/** A passage elsewhere in what the agent knows that still gives an old price. */
export type Mention = { id: string; where: string; text: string };
export type PriceReview = {
  rows: PriceRow[]; changes: PriceChange[]; mentions: Mention[];
  /** Replies waiting for approval in the inbox that quote an old price. */
  drafts: number;
};
export type PriceFailure = { ok: false; errors: SetupErrors; conflict?: boolean };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Fact = typeof knowledgeFacts.$inferSelect;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isPrice = (f: Fact) => f.category === "pricing";
const isNotOffered = (f: Fact) => f.category === "services" && f.key === "Not offered";
const isOffered = (f: Fact) => f.category === "services" && f.key === "Offered";

/** "Drain cleaning, Repiping" as a list. A priced name with a comma in it stays whole. */
function splitOffered(value: string, priced: string[]): string[] {
  const parts = value.split(", ").filter((p) => p.trim());
  const items: string[] = [];
  for (let i = 0; i < parts.length;) {
    let n = parts.length - i;
    while (n > 1 && !priced.some((p) => same(p, parts.slice(i, i + n).join(", ")))) n--;
    items.push(parts.slice(i, i + n).join(", "));
    i += n;
  }
  return items.filter((x, i) => items.findIndex((y) => same(x, y)) === i);
}

/** Saved from their own forms on the same page, and no part of a price review unless they name an amount. */
const isSeparate = (f: Fact) => (isNotOffered(f) || (f.category === WAYS_FACT.category && f.key === WAYS_FACT.key)) && !/\d|free/i.test(f.value);

async function load(tx: Tx | typeof db, tenantId: string) {
  // One after the other: a transaction is one connection.
  const facts = await tx.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, tenantId) });
  // Sorted here, not in SQL: a saved-back date has lost its microseconds, so an edited price would jump the queue.
  facts.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.key < b.key ? -1 : 1));
  const docs = await tx.query.knowledgeDocs.findMany({
    where: eq(knowledgeDocs.tenantId, tenantId), orderBy: [asc(knowledgeDocs.createdAt), asc(knowledgeDocs.id)],
  });
  const pricing = facts.filter(isPrice);
  const offeredFact = facts.find(isOffered);
  const offered = offeredFact ? splitOffered(offeredFact.value, pricing.map((f) => f.key)) : [];
  const place = (name: string) => offered.findIndex((o) => same(o, name));
  const [tenant] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId));
  const serviceMinutes = tenant?.settings?.serviceMinutes ?? {};
  // Shown as the booking code reads it, which never goes outside 15 to 480.
  const length = (name: string) => {
    const n = Object.entries(serviceMinutes).find(([k]) => same(k, name))?.[1];
    return Number.isFinite(n) ? String(Math.min(480, Math.max(15, Math.round(n!)))) : "";
  };
  const services = [
    ...pricing.map((f) => ({ name: f.key, price: f.value, minutes: length(f.key) })),
    ...offered.filter((o) => !pricing.some((f) => same(f.key, o))).map((name) => ({ name, price: "", minutes: length(name) })),
  ].sort((a, b) => place(a.name) - place(b.name));
  // Everything a review is based on, so a save can't rest on a stale one.
  const version = createHash("sha256").update(JSON.stringify([
    facts.filter((f) => !isSeparate(f)).map((f) => [f.category, f.key, f.value]).sort((a, b) => (a.join("\0") < b.join("\0") ? -1 : 1)),
    docs.map((d) => [d.id, d.title, d.content]),
    Object.entries(serviceMinutes).sort(([a], [b]) => (a < b ? -1 : 1)),
  ])).digest("hex");
  return { facts, docs, pricing, offeredFact, offered, services, version };
}

/** The services on the price list that have a length. */
export const serviceLengths = async (tx: Tx, tenantId: string) => (await load(tx, tenantId)).services.filter((s) => s.minutes);

const symbolFor = (country: string) => (Object.hasOwn(COUNTRIES, country) ? COUNTRIES[country as keyof typeof COUNTRIES].symbol : "$");

export async function loadPrices(tenantId: string): Promise<PriceList | null> {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return null;
  const { version, services } = await load(db, tenantId);
  return { version, services, symbol: symbolFor(tenant.country) };
}

/* ── Old prices repeated in prose ───────────────────────────────────────── */

const MONEY = new RegExp(String.raw`[$£€]\s?(${AMOUNT})|\b(${AMOUNT})\s?(?:dollars|pounds|quid|usd|cad|gbp)\b`, "gi");
const moneyIn = (s: string) => [...s.matchAll(MONEY)].map((m) => Number((m[1] ?? m[2]).replace(/,/g, "")));

/** Sentences with their trailing space. A question goes with its answer. */
function passages(body: string): string[] {
  const parts = body.split(/((?<=[.!?])\s+|\n+)/);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const piece = parts[i] + (parts[i + 1] ?? "");
    if (out.length && /\?\s*$/.test(out[out.length - 1])) out[out.length - 1] += piece;
    else if (piece) out.push(piece);
  }
  return out;
}

type Gone = { amounts: number[]; freeWords: string[] };

function goneFrom(changes: PriceChange[], symbol: string): Gone {
  const old = changes.filter((c) => c.was && c.was !== c.now);
  return {
    amounts: old.flatMap((c) => amountsIn(c.was, symbol)),
    // "Free" is a price too, but the word alone is everywhere ("feel free").
    freeWords: old.filter((c) => /\bfree\b/i.test(c.was))
      .flatMap((c) => (c.oldName ?? c.name).toLowerCase().match(/[a-z]{4,}/g) ?? []),
  };
}

const quotesOld = (s: string, gone: Gone) =>
  moneyIn(s).some((n) => gone.amounts.includes(n)) ||
  (/\bfree\b/i.test(s) && gone.freeWords.some((w) => s.toLowerCase().includes(w)));

/* ── Checking and saving ────────────────────────────────────────────────── */

const fail = (errors: SetupErrors, conflict?: boolean): PriceFailure => ({ ok: false, errors, ...(conflict ? { conflict } : {}) });

async function plan(tx: Tx | typeof db, tenantId: string, country: string, raw: unknown) {
  const parsed = EditSchema.safeParse(raw);
  if (!parsed.success) {
    return fail(Object.fromEntries(parsed.error.issues.map((i) => [
      i.path[0] === "rows" && i.path.length === 3 ? `services.${String(i.path[1])}.${String(i.path[2])}` : "form",
      i.path.length === 1 && i.code === "too_big" ? "60 services at most." : "That doesn't look right.",
    ])));
  }
  const edit = parsed.data;
  const now = await load(tx, tenantId);
  if (edit.version !== now.version) {
    return fail({ form: "These prices changed somewhere else since you opened them. Nothing was saved. Load the latest, then make your change again." }, true);
  }
  const before = edit.rows.map((r) => (r.original === null ? null : now.services.find((s) => s.name === r.original)));
  const used = edit.rows.filter((r) => r.original !== null).map((r) => r.original);
  if (before.includes(undefined) || new Set(used).size !== used.length) return fail({ form: "That doesn't look right. Load the page again." });

  const symbol = symbolFor(country);
  const untouched = (i: number) => before[i]?.name === edit.rows[i].name && before[i]?.price === edit.rows[i].price;
  const errors: SetupErrors = {};
  const minutesOf = (i: number) => edit.rows[i].minutes ?? before[i]?.minutes ?? "";
  const { services, amounts } = readServices(edit.rows.map((r, i) => ({ ...r, minutes: minutesOf(i) })), symbol, errors, untouched);
  const longest = longestOpening((await tx.query.locations.findMany({ where: eq(locations.tenantId, tenantId) })).flatMap((l) => l.hours));
  const notOffered = now.facts.find(isNotOffered)?.value.split(/[,\n]/).map((x) => squash(x).toLowerCase()) ?? [];
  edit.rows.forEach((r, i) => {
    if (HIDDEN.test(r.name + r.price)) errors[`services.${i}.name`] ??= "Remove the hidden characters and type it again.";
    // Services without a price are saved as one comma-separated list.
    else if (!untouched(i) && !r.price.trim() && r.name.includes(",")) errors[`services.${i}.name`] ??= "Leave out the comma, or add a price.";
    else if (before[i]?.name !== r.name && notOffered.includes(squash(r.name).toLowerCase())) errors[`services.${i}.name`] ??= "This is on your list of things you don't do. Take it off there first.";
    const length = readMinutes(minutesOf(i));
    const problem = minutesOf(i) !== before[i]?.minutes && "value" in length && tooLong(length.value, longest);
    if (problem) errors[`services.${i}.minutes`] ??= problem;
  });
  if (Object.keys(errors).length) return fail(errors);

  const changes: PriceChange[] = [];
  services.forEach((s, i) => {
    const old = before[i];
    const length = (old?.minutes ?? "") === s.minutes ? {} : { length: { was: old?.minutes ?? "", now: s.minutes! } };
    if (!old) changes.push({ kind: "added", name: s.name, was: "", now: s.price, ...length });
    else if (old.name !== s.name || old.price !== s.price || length.length) {
      changes.push({ kind: "changed", name: s.name, was: old.price, now: s.price, ...(old.name !== s.name ? { oldName: old.name } : {}), ...length });
    }
  });
  for (const s of now.services) if (!used.includes(s.name)) changes.push({ kind: "removed", name: s.name, was: s.price, now: "" });
  if (!changes.length) return fail({ form: "Nothing has changed yet." });

  const gone = goneFrom(changes, symbol);
  const sources = [
    ...now.facts.filter((f) => !isPrice(f) && !isOffered(f)).map((f) => ({ kind: "fact" as const, id: f.id, where: f.key, body: f.value })),
    ...now.docs.map((d) => ({ kind: "doc" as const, id: d.id, where: d.title, body: d.content })),
  ].map((s) => ({ ...s, parts: passages(s.body).map((p, i) => ({ id: `${s.id}:${i}`, text: p, old: quotesOld(p, gone) })) }))
    .filter((s) => s.parts.some((p) => p.old));
  return { ok: true as const, edit, now, services, amounts, changes, gone, sources };
}

/** What a save would do. Writes nothing. */
export async function reviewPrices(tenantId: string, raw: unknown): Promise<({ ok: true } & PriceReview) | PriceFailure> {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant) return fail({ form: "Business not found." });
  const p = await plan(db, tenantId, tenant.country, raw);
  if (!p.ok) return p;
  const waiting = await db.query.messages.findMany({
    where: and(eq(messages.tenantId, tenantId), eq(messages.status, "held_for_review")), columns: { body: true },
  });
  return {
    ok: true,
    rows: p.services.map((s, i) => ({ original: p.edit.rows[i].original, ...s })),
    changes: p.changes,
    mentions: p.sources.flatMap((s) => s.parts.filter((x) => x.old).map((x) => ({ id: x.id, where: s.where, text: squash(x.text) }))),
    drafts: waiting.filter((m) => quotesOld(m.body, p.gone)).length,
  };
}

/** Saves what the owner confirmed: all of it, or none. */
export async function savePrices(tenantId: string, raw: unknown): Promise<{ ok: true } | PriceFailure> {
  return db.transaction(async (tx) => {
    // Holds off a second save until this one is in; it then sees a new version.
    // Not "update", which would also hold up incoming messages.
    const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for("no key update");
    if (!tenant) return fail({ form: "Business not found." });
    const p = await plan(tx, tenantId, tenant.country, raw);
    if (!p.ok) return p;
    if (!p.edit.confirmed) return fail({ confirmed: "Tick the box once these are right." });
    const { now, changes } = p;

    // Delete then insert, so two services can swap names under the unique index.
    const replaced = changes.filter((c) => c.was).map((c) => c.oldName ?? c.name);
    if (replaced.length) {
      await tx.delete(knowledgeFacts).where(and(
        eq(knowledgeFacts.tenantId, tenantId), eq(knowledgeFacts.category, "pricing"), inArray(knowledgeFacts.key, replaced)));
    }
    const priced = changes.filter((c) => c.now);
    if (priced.length) {
      await tx.insert(knowledgeFacts).values(priced.map((c) => ({
        tenantId, category: "pricing", key: c.name, value: c.now,
        // An edited price keeps its place in the list.
        createdAt: now.pricing.find((f) => f.key === (c.oldName ?? c.name))?.createdAt,
      })));
    }

    // Applied as edits: a list written by hand keeps whatever wasn't touched.
    let offered = now.offeredFact ? now.offered : p.services.some((s) => !s.price) ? now.services.map((s) => s.name) : null;
    if (offered) {
      const removed = changes.filter((c) => c.kind === "removed").map((c) => c.name);
      const renamed = new Map(changes.filter((c) => c.oldName).map((c) => [c.oldName!.toLowerCase(), c.name]));
      offered = offered.filter((o) => !removed.some((r) => same(r, o))).map((o) => renamed.get(o.toLowerCase()) ?? o);
      for (const c of changes) {
        if ((c.kind === "added" || (c.kind === "changed" && !c.now)) && !offered.some((o) => same(o, c.name))) offered.push(c.name);
      }
      const where = and(eq(knowledgeFacts.tenantId, tenantId), eq(knowledgeFacts.category, "services"), eq(knowledgeFacts.key, "Offered"));
      const value = offered.join(", ");
      if (!value) await tx.delete(knowledgeFacts).where(where);
      else if (now.offeredFact) await tx.update(knowledgeFacts).set({ value }).where(where);
      else await tx.insert(knowledgeFacts).values({ tenantId, category: "services", key: "Offered", value });
    }

    const settings: TenantSettings = { ...tenant.settings };
    // A range set by hand stands until a price changes.
    if (changes.some((c) => c.was !== c.now)) Object.assign(settings, priceRange(p.amounts));
    const names = changes.filter((c) => c.kind !== "removed" && (c.kind === "added" || c.oldName)).map((c) => c.name.toLowerCase());
    if (names.length) settings.domainTerms = [...new Set([...(settings.domainTerms ?? []), ...names])];
    // Under the names now on the list. A length for anything that was never on it was set by hand, and stays.
    const byHand = Object.entries(settings.serviceMinutes ?? {}).filter(([k]) =>
      !now.services.some((s) => same(s.name, k)) && !p.services.some((s) => same(s.name, k)));
    const lengths = Object.fromEntries([...byHand, ...p.services.filter((s) => s.minutes).map((s) => [s.name, Number(s.minutes)] as const)]);
    settings.serviceMinutes = Object.keys(lengths).length ? lengths : undefined;
    // The reasons to call that /setup made from service names.
    if (settings.outboundReasons) {
      settings.outboundReasons = Object.fromEntries(Object.entries(settings.outboundReasons).flatMap(([key, reason]) => {
        const c = changes.find((x) => (x.kind === "removed" ? x.name : x.oldName) === reason);
        return !c ? [[key, reason]] : c.kind === "removed" ? [] : [[key, c.name]];
      }));
    }
    await tx.update(tenants).set({ settings }).where(eq(tenants.id, tenantId));

    const taken: string[] = [];
    for (const s of p.sources) {
      const left = s.parts.filter((x) => {
        const drop = x.old && !p.edit.keep.includes(x.id);
        if (drop) taken.push(`${s.where}: ${squash(x.text)}`);
        return !drop;
      });
      if (left.length === s.parts.length) continue;
      const body = left.map((x) => x.text).join("").trim();
      if (s.kind === "fact") {
        if (body) await tx.update(knowledgeFacts).set({ value: body }).where(eq(knowledgeFacts.id, s.id));
        else await tx.delete(knowledgeFacts).where(eq(knowledgeFacts.id, s.id));
        continue;
      }
      // Its chunks are copies of the text. They come back without embeddings,
      // which need a model: word search finds them until `npm run index`.
      const old = await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.docId, s.id)).returning({ id: knowledgeChunks.id });
      if (!body) { await tx.delete(knowledgeDocs).where(eq(knowledgeDocs.id, s.id)); continue; }
      await tx.update(knowledgeDocs).set({ content: body, tokenEstimate: Math.ceil(body.length / 4) }).where(eq(knowledgeDocs.id, s.id));
      const chunks = old.length ? chunkText(body) : [];
      if (chunks.length) {
        await tx.insert(knowledgeChunks).values(chunks.map((content, ordinal) => ({
          tenantId, docId: s.id, ordinal, content, tokenEstimate: Math.ceil(content.length / 4),
        })));
      }
    }

    await tx.insert(events).values({ tenantId, type: "prices_changed", payload: { changes, removedText: taken } });
    return { ok: true };
  });
}
