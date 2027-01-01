import { and, asc, desc, eq } from "drizzle-orm";
import { db, events } from "@/server/db";
import { fitDelayModel, negativeWeight } from "@/server/learning/delayed-feedback";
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

export async function getResults(tenantId: string): Promise<Result[]> {
  const rows = await db.query.events.findMany({
    where: and(eq(events.tenantId, tenantId), eq(events.type, RESULT)), orderBy: asc(events.createdAt),
  });
  const latest = new Map<string, Result>();
  for (const { payload } of rows) latest.set(key(payload as Result), payload as Result);
  // All zeros is how the owner takes an entry back out.
  return [...latest.values()].filter((r) => r.spend || r.clicks || r.leads || r.sales || r.revenue);
}

const COLUMNS = ["test", "start", "end", "spend", "clicks", "leads", "sales", "revenue"] as const;
export const CSV_HEADER = COLUMNS.join(",");
const LIMITS = { spend: 10_000_000, clicks: 100_000_000, leads: 10_000_000, sales: 1_000_000, revenue: 1_000_000_000 };

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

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
  const existing = await getResults(tenantId);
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

/** What to do with the next month's budget, given everything entered so far. */
export async function getAdvice(tenantId: string, brief: Brief, plan: Plan, results: Result[], now = Date.now()): Promise<Advice> {
  const delay = results.length ? await fitDelayModel(tenantId) : null;
  return advise({
    queue: plan.queue.map((t) => t.id), slots: plan.first.tests.length, results,
    price: brief.price, worth: plan.worth, budget: brief.monthlyBudget,
    arrived: (r) => (delay ? negativeWeight((now - Date.parse(r.end)) / 86400_000, delay) : 1),
  });
}
