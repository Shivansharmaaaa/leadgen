"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/server/auth/owner";
import { buildPlan, type BriefErrors } from "@/server/audience/plan";
import { exportAudience, FORMATS, recordAdConsent, SEEDS, type Export, type Format, type Seed } from "@/server/audience/seeds";
import { getBrief, parseCsv, saveBrief, saveResults } from "@/server/audience/store";
import { canSuggest, suggestWording, type Ideas } from "@/server/audience/suggest";
import { getTenant } from "@/server/settings";

/** What was typed comes back with an error, because React empties a form once its action has run. */
export type FormState = { error?: string; saved?: string; values?: Record<string, string> } | undefined;
export type BriefState = { errors?: BriefErrors; saved?: string; values?: Record<string, string> } | undefined;

async function tenantOrThrow() {
  await requireOwner();
  const tenant = await getTenant();
  if (!tenant) throw new Error("tenant not found — run npm run seed");
  return tenant;
}

const fields = (form: FormData) => Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)]));

export async function submitBrief(_: BriefState, form: FormData): Promise<BriefState> {
  const t = await tenantOrThrow();
  const values = fields(form);
  const r = await saveBrief(t.id, values);
  if (!r.ok) return { errors: r.errors, values };
  revalidatePath("/audience");
  return { saved: "Saved. Your plan is ready above.", values };
}

async function store(rows: (price: number) => Record<string, string>[] | string): Promise<FormState> {
  const t = await tenantOrThrow();
  const brief = await getBrief(t.id);
  if (!brief) return { error: "Save the brief first." };
  const given = rows(brief.price);
  if (typeof given === "string") return { error: given };
  const r = await saveResults(t.id, given, buildPlan(brief), brief.price);
  if (!r.ok) return { error: r.error };
  revalidatePath("/audience");
  return { saved: `Saved ${r.value} result${r.value === 1 ? "" : "s"}. The next step is updated.` };
}

const keep = (s: FormState, form: FormData): FormState => (s?.error ? { ...s, values: fields(form) } : s);

export async function submitResult(_: FormState, form: FormData): Promise<FormState> {
  return keep(await store(() => [fields(form)]), form);
}

export async function importResults(_: FormState, form: FormData): Promise<FormState> {
  const parsed = parseCsv(String(form.get("csv") ?? "").slice(0, 500_000));
  return keep(await store(() => (parsed.ok ? parsed.rows : parsed.error)), form);
}

export async function submitConsent(_: FormState, form: FormData): Promise<FormState> {
  const t = await tenantOrThrow();
  const granted = form.get("decision") !== "withdrew";
  const r = await recordAdConsent(t.id, {
    people: String(form.get("people") ?? ""), granted, wording: String(form.get("wording") ?? ""),
    businessName: t.settings?.businessName ?? t.name, country: t.country,
  });
  if (!r.ok) return { error: r.error, values: fields(form) };
  const { matched, unknown } = r.value!;
  return { saved: `Recorded for ${matched} contact${matched === 1 ? "" : "s"}.${unknown ? ` ${unknown} not found in your contacts, so nothing was recorded for them.` : ""}` };
}

export async function downloadAudience(_: Export | undefined, form: FormData): Promise<Export> {
  const t = await tenantOrThrow();
  const format = String(form.get("format")), seed = String(form.get("seed"));
  if (!Object.hasOwn(FORMATS, format) || !Object.hasOwn(SEEDS, seed)) return { ok: false, reason: "Choose a platform and a group." };
  return exportAudience(t.id, await getBrief(t.id), format as Format, seed as Seed);
}

export async function suggest(_: { ideas?: Ideas; error?: string } | undefined): Promise<{ ideas?: Ideas; error?: string }> {
  const t = await tenantOrThrow();
  const brief = await getBrief(t.id);
  if (!brief || !canSuggest()) return { error: "Suggestions aren't available." };
  try {
    const ideas = await suggestWording(brief, buildPlan(brief));
    return ideas ? { ideas } : { error: "No usable suggestions this time. The plan works without them." };
  } catch (err) {
    console.error("audience suggestions failed", err);
    return { error: "The AI service didn't answer. The plan works without it." };
  }
}
