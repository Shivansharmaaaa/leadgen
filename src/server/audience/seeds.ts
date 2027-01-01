import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { appointments, contacts, db, events, leadFeatures, leads, suppressions, tenants } from "@/server/db";
import { normalizeEmail, normalizePhone } from "@/server/core/phone";
import { identifierHash } from "@/server/core/suppression";
import { fitUpliftModel, scoreUplift } from "@/server/learning/incrementality";
import type { Result } from "@/server/settings";
import { cautionsFor, type Brief } from "./plan";

/**
 * Customer lists for ad matching.
 *
 * The contact record holds consent to texts, to email and to call recording.
 * None of those is consent to hand someone's details to an ad platform, and
 * hashing them first doesn't change that (see R8 in the research doc). So ad
 * consent is its own record: the wording the person agreed to, kept as an
 * event on the contact, which erasure deletes along with them.
 */
const CONSENT = "ad_matching_consent";

/** SHA-256 in the exact form each platform documents; they differ on "+" and on Gmail dots. */
const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const googleEmail = (e: string) => e.replace(/^(.*)(@(?:gmail|googlemail)\.com)$/, (_, name: string, domain: string) => name.replace(/\./g, "") + domain);

type Id = { email: string | null; phone: string | null };
const both = (c: Id, email: (e: string) => string, phone: (p: string) => string) =>
  [[c.email ? sha256(email(c.email)) : "", c.phone ? sha256(phone(c.phone)) : ""].join(",")];
const same = (s: string) => s;

export const FORMATS = {
  meta: { name: "Meta (Instagram, Facebook)", header: "email,phone", named: /\b(?:meta|facebook|instagram)\b/i, min: 0,
    lines: (c: Id) => both(c, same, (p) => p.replace(/\D/g, "")) },
  google: { name: "Google and YouTube", header: "Email,Phone", named: /\b(?:google|youtube)\b/i, min: 100,
    lines: (c: Id) => both(c, googleEmail, same) },
  // TikTok takes one identifier per line, so each kind is its own file.
  tiktok_email: { name: "TikTok (emails)", header: "Email_SHA256", named: /\btiktok\b/i, min: 1000,
    lines: (c: Id) => (c.email ? [sha256(c.email)] : []) },
  tiktok_phone: { name: "TikTok (phones)", header: "Phone_SHA256", named: /\btiktok\b/i, min: 1000,
    lines: (c: Id) => (c.phone ? [sha256(c.phone)] : []) },
};
export type Format = keyof typeof FORMATS;

export const SEEDS = { best: "Best customers (top half by value)", customers: "All customers", enquiries: "Asked but didn't buy" };
export type Seed = keyof typeof SEEDS;

const ANY_PLATFORM = /\b(?:ad(?:vertising)? platforms?|advertising partners?|social media platforms?)\b/i;

export function recommendedAdConsent(businessName: string): string {
  return `I agree that ${businessName} may share my email address and phone number, in scrambled (hashed) form, with advertising platforms ` +
    "such as Meta, Google and TikTok, to show relevant ads to me and to people like me. This is optional and I can withdraw at any time.";
}

/** Record that these existing contacts agreed to ad matching, or withdrew. Never creates a contact. */
export async function recordAdConsent(tenantId: string, input: {
  people: string; granted: boolean; wording: string; businessName: string; country: string;
}): Promise<Result<{ matched: number; unknown: number }>> {
  const wording = input.wording.replace(/\s+/g, " ").trim();
  if (input.granted) {
    const problem = wording.length > 2000 ? "is too long"
      : !wording.toLowerCase().includes(input.businessName.toLowerCase()) ? `doesn't name ${input.businessName}`
      : !/\b(?:share|send|upload|match|disclose|provide)\b/i.test(wording) || !/\b(?:ads?|adverts?|advertis\w+)\b/i.test(wording)
        ? "doesn't say their details are shared for advertising"
      : !ANY_PLATFORM.test(wording) && !Object.values(FORMATS).some((f) => f.named.test(wording)) ? "doesn't say which platforms" : null;
    if (problem) return { ok: false, error: `That wording ${problem}, so it doesn't cover ad matching. Agreeing to texts or emails isn't enough.` };
  }
  const wanted = new Set(input.people.split(/[\n,;]+/).map((p) => p.trim()).filter(Boolean)
    .map((p) => normalizeEmail(p) ?? normalizePhone(p, input.country) ?? p));
  if (!wanted.size) return { ok: false, error: "Paste at least one email address or phone number." };

  const all = await db.query.contacts.findMany({ where: eq(contacts.tenantId, tenantId) });
  const found = new Set<string>(), ids: string[] = [];
  for (const c of all) {
    const hit = [normalizeEmail(c.primaryEmail), c.primaryPhone && normalizePhone(c.primaryPhone, input.country)].filter((v): v is string => Boolean(v && wanted.has(v)));
    if (hit.length) { ids.push(c.id); hit.forEach((h) => found.add(h)); }
  }
  if (ids.length) {
    await db.insert(events).values(ids.map((contactId) => ({
      tenantId, contactId, type: CONSENT, payload: { granted: input.granted, ...(input.granted ? { wording } : {}) },
    })));
  }
  return { ok: true, value: { matched: ids.length, unknown: wanted.size - found.size } };
}

/** Each contact's current ad consent wording. An opt-out after agreeing ends it, even if they later rejoin texts. */
async function adConsent(tenantId: string): Promise<Map<string, string>> {
  const rows = await db.query.events.findMany({
    where: and(eq(events.tenantId, tenantId), inArray(events.type, [CONSENT, "opt_out"]), isNotNull(events.contactId)),
    orderBy: asc(events.createdAt),
  });
  const out = new Map<string, string>();
  for (const e of rows) {
    if (e.type === CONSENT && e.payload.granted === true) out.set(e.contactId!, String(e.payload.wording));
    else out.delete(e.contactId!);
  }
  return out;
}

const covers = (wording: string, f: (typeof FORMATS)[Format]) => ANY_PLATFORM.test(wording) || f.named.test(wording);

/** Did this person agree to their details going to this platform for ads? */
export async function agreedToAds(tenantId: string, contactId: string, format: Format): Promise<boolean> {
  const wording = (await adConsent(tenantId)).get(contactId);
  return Boolean(wording && covers(wording, FORMATS[format]));
}

export type Export =
  | { ok: true; csv: string; people: number; warning?: string }
  | { ok: false; reason: string };

export async function exportAudience(tenantId: string, brief: Brief | null, format: Format, seed: Seed): Promise<Export> {
  if (!brief) return { ok: false, reason: "Fill in the brief first, so Leadgen can check whether this kind of business may use customer lists." };
  const barred = cautionsFor(brief.sells).find((c) => c.noLists);
  if (barred) return { ok: false, reason: `Nothing exported. This looks like a ${barred.category} business, and its customer list would reveal something sensitive about each person.` };

  const consent = await adConsent(tenantId);
  const f = FORMATS[format];
  const covered = new Set([...consent].filter(([, wording]) => covers(wording, f)).map(([id]) => id));
  if (!covered.size) {
    return { ok: false, reason: `Nothing exported. No one has a recorded agreement to share their details with ${f.name}. ` +
      "Agreeing to texts or emails doesn't cover this. Add the wording below to your checkout or form, then record who agreed." };
  }

  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  const country = tenant?.country ?? "US";
  const [people, blocked, allLeads, done] = await Promise.all([
    db.query.contacts.findMany({ where: and(eq(contacts.tenantId, tenantId), eq(contacts.doNotContact, false)) }),
    db.query.suppressions.findMany({ where: eq(suppressions.tenantId, tenantId) }),
    db.query.leads.findMany({ where: eq(leads.tenantId, tenantId) }),
    db.query.appointments.findMany({ where: and(eq(appointments.tenantId, tenantId), eq(appointments.status, "completed")) }),
  ]);
  const erased = new Set(blocked.map((s) => s.identifierHash));

  const value = new Map<string, number>(done.map((a) => [a.contactId, 0]));
  for (const l of allLeads) if (l.status === "won") value.set(l.contactId, (value.get(l.contactId) ?? 0) + Number(l.estimatedValue ?? 0));
  const asked = new Set(allLeads.map((l) => l.contactId).filter((id) => !value.has(id)));
  if (seed === "enquiries") await dropLeaveAlone(tenantId, asked);

  let chosen = people
    .filter((c) => covered.has(c.id) && (seed === "enquiries" ? asked.has(c.id) : value.has(c.id)))
    .map((c) => ({ id: c.id, email: normalizeEmail(c.primaryEmail), phone: c.primaryPhone ? normalizePhone(c.primaryPhone, country) : null }))
    .filter((c) => (c.email || c.phone) && ![c.email, c.phone].some((v) => v && erased.has(identifierHash(tenantId, v))));
  if (seed === "best") chosen = chosen.sort((a, b) => value.get(b.id)! - value.get(a.id)!).slice(0, Math.ceil(chosen.length / 2));

  const lines = [...new Set(chosen.flatMap((c) => f.lines(c)))];
  if (!lines.length) return { ok: false, reason: "Nothing exported. No one in this group has agreed, is still contactable and has the right details on file." };
  await db.insert(events).values({ tenantId, type: "audience_exported", payload: { format, seed, people: lines.length } });
  return {
    ok: true, people: lines.length, csv: [f.header, ...lines].join("\n") + "\n",
    warning: lines.length < f.min ? `${f.name} needs at least ${f.min.toLocaleString("en-US")} entries, so this list is too small to use yet.` : undefined,
  };
}

/** Where past campaigns show that contact makes someone less likely to book, leave them out of ads too. */
async function dropLeaveAlone(tenantId: string, ids: Set<string>): Promise<void> {
  const model = await fitUpliftModel(tenantId);
  if (!model.usable) return;
  const rows = await db.select({ contactId: leads.contactId, features: leadFeatures }).from(leadFeatures)
    .innerJoin(leads, eq(leads.id, leadFeatures.leadId)).where(eq(leadFeatures.tenantId, tenantId));
  for (const r of rows) if (scoreUplift(model, r.features, 0).segment === "do_not_disturb") ids.delete(r.contactId);
}
