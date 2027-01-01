import { and, asc, eq } from "drizzle-orm";
import { db, prospectOutcomes, prospectPlaces, prospects, prospectSignals } from "@/server/db";
import { normalizeEmail, normalizePhone } from "@/server/core/phone";
import {
  foldOutcomes, labelOf, learn, learnPlays, LOST_REASONS, OUTCOMES, type Candidate, type Example, type Outcome, type State,
} from "./learn";
import { PLAYS } from "./plays";
import { readSignals, readTrades, SIGNAL_KEYS, SIGNAL_KIND_KEYS, strength, type FreshSignal, type SignalKind } from "./signals";
import type { Found, ProspectRow } from "./sources";

/** One page there is not one business, so these can't be a dedupe key. */
const SHARED_HOSTS = /(?:^|\.)(?:facebook|instagram|linkedin|google|yelp|linktr|nextdoor|angi|thumbtack)\.\w+$/;

export function domainOf(website: string | null): string | null {
  if (!website) return null;
  const host = new URL(website).hostname.replace(/^www\./, "");
  return SHARED_HOSTS.test(host) ? null : host;
}

/** What the CSV's status column says happened. Research and draft stages aren't outcomes. */
const CSV_OUTCOME: Record<string, Outcome> = {
  sent: "contacted", replied: "replied", demo: "demo", won: "won", lost: "lost", do_not_contact: "do_not_contact",
};
const STAGE: Record<string, number> = { contacted: 1, replied: 2, demo: 3, won: 4, lost: 4 };

export type Saved = { added: number; updated: number; places: number; skipped: string[] };

/** Safe to run again: research is refreshed, outcomes only ever gain events. */
export async function saveFound(found: Found[], source: string): Promise<Saved> {
  const report: Saved = { added: 0, updated: 0, places: 0, skipped: [] };
  for (const f of found) {
    if (f.kind === "place") {
      const kept = await db.insert(prospectPlaces).values({ placeId: f.placeId }).onConflictDoNothing().returning();
      report.places += kept.length;
      continue;
    }
    const result = await saveRow(f.row, source);
    if (result === "added" || result === "updated") report[result]++;
    else report.skipped.push(`${f.row.name || "(no name)"}: ${result}`);
    for (const bad of f.row.badFresh) report.skipped.push(`${f.row.name}: why_now entry needs a known kind, a past date and a link: ${bad}`);
  }
  return report;
}

async function saveRow(row: ProspectRow, source: string): Promise<string> {
  const domain = domainOf(row.website);
  const phone = normalizePhone(row.phone ?? "", row.country);
  if (!row.name) return "no business name";
  if (!domain && !phone) return "no website or valid phone to tell it apart by";

  return db.transaction(async (tx) => {
    const byDomain = domain ? await tx.query.prospects.findFirst({ where: eq(prospects.domain, domain) }) : undefined;
    const old = byDomain ?? (phone ? await tx.query.prospects.findFirst({ where: eq(prospects.phone, phone) }) : undefined);
    const research = {
      name: row.name, trade: row.trade, city: row.city, country: row.country, phone: phone ?? old?.phone ?? null,
      // The domain is the identity: a second site found by phone doesn't replace it.
      domain: old?.domain ?? domain, website: old?.domain ? old.website : row.website,
      publicEmail: normalizeEmail(row.publicEmail), fit: row.fit, pain: row.pain, evidence: row.evidence,
      evidenceUrls: row.evidenceUrls, lawfulBasis: row.lawfulBasis, nextAction: row.nextAction, updatedAt: new Date(),
    };
    const id = old
      ? (await tx.update(prospects).set(research).where(eq(prospects.id, old.id)).returning())[0].id
      : (await tx.insert(prospects).values(research).returning())[0].id;

    // Replaced, not merged: a signal the newer research dropped is unknown again.
    await tx.delete(prospectSignals).where(and(eq(prospectSignals.prospectId, id), eq(prospectSignals.source, source)));
    const signals = readSignals(row.evidence);
    const values = SIGNAL_KEYS.filter((k) => signals[k] !== undefined).map((key) => ({
      prospectId: id, key, value: signals[key] ? "yes" : "no", source,
      evidenceUrl: row.evidenceUrls[0] ?? null, fetchedAt: row.researchedAt,
    }));
    if (values.length) await tx.insert(prospectSignals).values(values);
    for (const f of row.fresh) await putFresh(tx, id, f, source);

    // The file may move a prospect forward, never back over what the owner recorded.
    const kind = CSV_OUTCOME[row.status];
    if (kind) {
      const log = await tx.query.prospectOutcomes.findMany({ where: eq(prospectOutcomes.prospectId, id) });
      const furthest = Math.max(0, ...log.map((e) => STAGE[e.kind] ?? 0));
      const stopped = log.some((e) => e.kind === "do_not_contact");
      if (!stopped && (kind === "do_not_contact" || STAGE[kind] > furthest)) {
        await tx.insert(prospectOutcomes).values({ prospectId: id, kind, source });
      }
    }
    return old ? "updated" : "added";
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The latest sighting of each kind per source. */
async function putFresh(tx: Tx | typeof db, prospectId: string, f: FreshSignal, source: string) {
  const values = { value: "yes", evidenceUrl: f.url, fetchedAt: f.seenAt, expiresAt: f.expiresAt, note: f.note };
  await tx.insert(prospectSignals).values({ prospectId, key: f.kind, source, ...values })
    .onConflictDoUpdate({ target: [prospectSignals.prospectId, prospectSignals.key, prospectSignals.source], set: values });
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One entered by hand. Kept when the CSV is imported again. */
export async function addSignal(id: string, f: FreshSignal): Promise<boolean> {
  if (!UUID.test(id) || !(await db.query.prospects.findFirst({ where: eq(prospects.id, id) }))) return false;
  await putFresh(db, id, f, "owner");
  return true;
}

/** Append one outcome. do_not_contact is final: nothing can follow it. */
export async function recordOutcome(id: string, kind: string, reason: string | null, source: string, play: string | null = null): Promise<boolean> {
  if (kind !== "undo" && !(OUTCOMES as readonly string[]).includes(kind)) return false;
  if (kind === "lost" && !(reason && Object.hasOwn(LOST_REASONS, reason))) return false;
  const used = play ? PLAYS.find((p) => p.id === play) : undefined;
  if (!UUID.test(id) || (play && !used)) return false;
  return db.transaction(async (tx) => {
    // Locked, so a double tap can't log the same thing twice.
    const [found] = await tx.select({ id: prospects.id }).from(prospects).where(eq(prospects.id, id)).for("update");
    if (!found) return false;
    const now = foldOutcomes(await tx.query.prospectOutcomes.findMany({
      where: eq(prospectOutcomes.prospectId, id), orderBy: asc(prospectOutcomes.id),
    }));
    if (now.status === "do_not_contact" || now.status === kind || (kind === "undo" && now.status === "new")) return false;
    await tx.insert(prospectOutcomes).values({ prospectId: id, kind, reason: kind === "lost" ? reason : null, source,
      play: used ? `${used.id}@${used.version}` : null });
    return true;
  });
}

export type Prospect = Candidate & { row: typeof prospects.$inferSelect; state: State; blocked: boolean; why: FreshSignal[] };

const isKind = (key: string): key is SignalKind => (SIGNAL_KIND_KEYS as string[]).includes(key);

/** Kinds a play can be matched on. Research that found no online booking counts as well as a fresh sighting. */
export const playSignals = (p: Prospect): string[] =>
  [...new Set([...p.why.map((s) => s.kind), ...(p.signals.online_booking === false ? ["no_online_booking"] : [])])];

function byProspect<T extends { prospectId: string }>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of rows) map.set(r.prospectId, [...(map.get(r.prospectId) ?? []), r]);
  return map;
}

/** Everything the page needs. shortcut: reads the whole table, page it past a few thousand prospects. */
export async function loadProspects(now = new Date()) {
  const [rows, signals, log] = await Promise.all([
    db.query.prospects.findMany({ orderBy: asc(prospects.name) }),
    db.query.prospectSignals.findMany(),
    db.query.prospectOutcomes.findMany({ orderBy: asc(prospectOutcomes.id) }),
  ]);
  const signalsOf = byProspect(signals);
  const logOf = byProspect(log);

  const all: Prospect[] = rows.map((row) => {
    const found = signalsOf.get(row.id) ?? [];
    const state = foldOutcomes(logOf.get(row.id) ?? []);
    // Judged as things stood when they were contacted, or a signal that has since expired would look irrelevant.
    const at = state.firstAt ?? now;
    const why = found.flatMap((s): FreshSignal[] => s.expiresAt && s.evidenceUrl && isKind(s.key)
      ? [{ kind: s.key, seenAt: s.fetchedAt, expiresAt: s.expiresAt, url: s.evidenceUrl, note: s.note }] : [])
      .filter((s) => strength(s, at) > 0).sort((a, b) => strength(b, at) - strength(a, at));
    const signals = Object.fromEntries(found.filter((s) => !s.expiresAt).map((s) => [s.key, s.value === "yes"]));
    if (why.some((s) => s.kind === "no_online_booking")) signals.online_booking ??= false;
    // Weakest first, so the freshest sighting of a kind is the one kept.
    const fresh = Object.fromEntries([...why].reverse().map((s) => [s.kind, strength(s, at)]));
    return {
      id: row.id, name: row.name, fit: row.fit, pain: row.pain, trades: readTrades(row.trade), signals, fresh,
      row, state, blocked: false, why: why.filter((s, i) => why.findIndex((o) => o.kind === s.kind) === i),
    };
  });

  // A business that said stop may also be listed under a second site: same phone or email, same answer.
  const stopped = new Set(all.filter((p) => p.state.status === "do_not_contact").flatMap((p) => [p.row.phone, p.row.publicEmail]));
  stopped.delete(null);
  for (const p of all) p.blocked = p.state.status === "do_not_contact" || stopped.has(p.row.phone) || stopped.has(p.row.publicEmail);

  const examples: Example[] = [];
  for (const p of all) {
    const label = p.blocked ? null : labelOf(p.state, now);
    if (label !== null) examples.push({ ...p, label, won: p.state.status === "won", play: p.state.play });
  }
  const model = learn(examples);
  return {
    all, examples, model, plays: learnPlays(examples, model, PLAYS.map((p) => p.id)),
    /** Never contacted, and nobody said stop. */
    open: all.filter((p) => p.state.status === "new" && !p.blocked),
    waiting: all.filter((p) => !p.blocked && (p.state.status === "contacted" || p.state.status === "replied") && labelOf(p.state, now) === null).length,
  };
}
