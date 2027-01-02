import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, events } from "@/server/db";
import { fitDelayModel, negativeWeight, type DelayModel } from "@/server/learning/delayed-feedback";
import type { Result as Outcome } from "@/server/settings";
import { advise, type Advice, type Result } from "./learn";
import { readBrief, type Brief, type BriefErrors, type Plan } from "./plan";

/**
 * The brief and the results live in the append-only events log: the newest
 * brief wins, and entering a test's dates again replaces what was there.
 */
const BRIEF = "audience_brief";
const RESULT = "audience_result";

export async function saveBrief(tenantId: string, raw: Record<string, unknown>): Promise<{ ok: true } | { ok: false; errors: BriefErrors }> {
  const r = readBrief(raw);
  if (!r.ok) return r;
  await db.insert(events).values({ tenantId, type: BRIEF, payload: r.brief });
  return { ok: true };
}

export async function getBrief(tenantId: string): Promise<Brief | null> {
  const row = await db.query.events.findFirst({
    where: and(eq(events.tenantId, tenantId), eq(events.type, BRIEF)), orderBy: desc(events.createdAt),
  });
  // Read through the same rules, so a brief saved under older rules is asked for again rather than half-used.
  const r = row && readBrief(row.payload);
  return r?.ok ? r.brief : null;
}

const key = (r: Result) => `${r.arm}|${r.start}|${r.end}`;
/** Results for boilers say nothing about drain clearing, though both plans share test codes. */
const product = (b: Pick<Brief, "kind" | "sells">) => `${b.kind}|${b.sells.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`;

export type Saved = Result & { /** When it was last entered: sales after that aren't in it. */ entered: number };

/** Results for what this brief sells, and how many belong to other products. Without a brief, all are current. */
export async function getResults(tenantId: string, brief?: Brief | null): Promise<Saved[]> {
  return (await loadResults(tenantId, brief)).current;
}

export async function loadResults(tenantId: string, brief?: Brief | null): Promise<{ current: Saved[]; other: number }> {
  const rows = await db.query.events.findMany({
    where: and(eq(events.tenantId, tenantId), inArray(events.type, [BRIEF, RESULT])), orderBy: asc(events.createdAt),
  });
  const latest = new Map<string, Saved & { product: string | null }>();
  let sold: string | null = null;
  for (const { type, payload, createdAt } of rows) {
    if (type === BRIEF) { sold = product(payload as Brief); continue; }
    const r = payload as Result;
    latest.set(`${sold}|${key(r)}`, { ...r, entered: createdAt.getTime(), product: sold });
  }
  // All zeros is how the owner takes an entry back out.
  const kept = [...latest.values()].filter((r) => r.spend || r.clicks || r.leads || r.sales || r.revenue);
  const mine = brief ? product(brief) : null;
  const current = kept.filter((r) => !mine || !r.product || r.product === mine).map(({ product: _p, ...r }) => r);
  return { current, other: kept.length - current.length };
}

const COLUMNS = ["test", "start", "end", "spend", "clicks", "leads", "sales", "revenue"] as const;
export const CSV_HEADER = COLUMNS.join(",");
const LIMITS = { spend: 10_000_000, clicks: 100_000_000, leads: 10_000_000, sales: 1_000_000, revenue: 1_000_000_000 };

export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

/** Cells of one line, keeping commas inside quotes ("1,250.00"). */
const cells = (line: string) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1]?.replace(/""/g, '"') ?? m[2] ?? "").trim());

export function parseCsv(text: string): { ok: true; rows: Record<string, string>[] } | { ok: false; error: string } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const head = lines.length ? cells(lines[0].replace(/^\uFEFF/, "")).map((h) => h.toLowerCase()) : [];
  const missing = COLUMNS.filter((c) => c !== "clicks" && c !== "leads" && c !== "revenue" && !head.includes(c));
  if (missing.length) return { ok: false, error: `The first line needs these columns: ${missing.join(", ")}.` };
  if (lines.length > 1001) return { ok: false, error: "1,000 rows at most in one go." };
  return { ok: true, rows: lines.slice(1).map((l) => { const c = cells(l); return Object.fromEntries(head.map((h, i) => [h, c[i] ?? ""])); }) };
}

/** All rows or none, so a half-imported file never skews the advice. */
export async function saveResults(
  tenantId: string, rows: Record<string, string>[], plan: Plan, price: number, today = new Date().toISOString().slice(0, 10),
): Promise<Outcome<number>> {
  if (!rows.length) return { ok: false, error: "There are no results to save." };
  const known = new Set(plan.queue.map((t) => t.id));
  const existing = await getResults(tenantId, await getBrief(tenantId));
  const fresh: Result[] = [];
  for (const [i, raw] of rows.entries()) {
    const at = rows.length > 1 ? `Row ${i + 1}: ` : "";
    const fail = (error: string) => ({ ok: false as const, error: at + error });
    const arm = raw.test ?? "", start = raw.start ?? "", end = raw.end ?? "";
    if (!known.has(arm)) return fail(`"${arm}" isn't a test in this plan.`);
    if (!isDate(start) || !isDate(end)) return fail("Dates must look like 2027-01-31.");
    if (start > end) return fail("The start date is after the end date.");
    if (end > today) return fail("The end date is in the future.");
    const n = {} as Record<keyof typeof LIMITS, number>;
    for (const [k, max] of Object.entries(LIMITS) as [keyof typeof LIMITS, number][]) {
      n[k] = Number((raw[k] ?? "").replace(/[$£,\s]/g, "") || 0);
      if (!(n[k] >= 0 && n[k] <= max)) return fail(`"${raw[k]}" isn't a valid number for ${k}.`);
      if (k !== "spend" && k !== "revenue" && !Number.isInteger(n[k])) return fail(`${k} must be a whole number.`);
    }
    // Revenue left blank means "the usual price", which the form says.
    if (n.sales && !(raw.revenue ?? "").trim()) n.revenue = n.sales * price;
    if (!n.sales && n.revenue) return fail("There is revenue but no sales.");
    const row: Result = { arm, start, end, ...n };
    const clash = [...existing, ...fresh].find((o) => o.arm === arm && o.start <= end && o.end >= start && (fresh.includes(o) || key(o) !== key(row)));
    if (clash) return fail(`These dates overlap ${clash.start} to ${clash.end}, already entered for this test.`);
    fresh.push(row);
  }
  await db.insert(events).values(fresh.map((payload) => ({ tenantId, type: RESULT, payload })));
  return { ok: true, value: fresh.length };
}

const DAY = 86400_000;

/**
 * Share of a result's sales that had come in when it was entered. Counted from
 * the entry, not from now: a row nobody has touched since can't hold later
 * sales. Spend is taken as even across its dates.
 */
export function arrivedShare(r: Saved, delay: DelayModel): number {
  const start = Date.parse(r.start), days = Math.round((Date.parse(r.end) - start) / DAY) + 1;
  let share = 0;
  for (let d = 0; d < days; d++) share += negativeWeight((r.entered - start) / DAY - d, delay);
  return share / days;
}

/** What to do with the next month's budget, given everything entered so far. */
export async function getAdvice(tenantId: string, brief: Brief, plan: Plan, results: Saved[]): Promise<Advice> {
  const delay = results.length ? await fitDelayModel(tenantId) : null;
  return advise({
    queue: plan.queue.map((t) => t.id), slots: plan.first.tests.length, results,
    price: brief.price, worth: plan.worth, budget: brief.monthlyBudget,
    arrived: (r) => (delay ? arrivedShare(r as Saved, delay) : 1),
  });
}
