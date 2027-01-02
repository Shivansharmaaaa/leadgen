import { OWN, VOICES } from "@/server/voice/voices";
import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, knowledgeFacts, locations, staff, tenants, type BusinessHours, type TenantSettings } from "@/server/db";
import { normalizePhone } from "@/server/core/phone";
import { WAYS_FACT, WAY_KEYS, readAddress, readAtOnce, readList, readNotDone, readWays, sortHours, staysPut, waysValue, type Address, type Way } from "@/server/core/ways";
import type { QuoteSettings } from "@/server/features/quotes";
import { assertPublicHttps, WEBHOOK_EVENTS } from "@/server/features/webhooks";

/**
 * What an owner can change from /settings, validated here so the page, a
 * script and a test all go through the same rules. Every function returns
 * an error message rather than throwing, because each one ends up as a line
 * of text next to a form field.
 */

export type Result<T = undefined> = { ok: true; value?: T } | { ok: false; error: string; value?: undefined };

/** Takes a slug on purpose: what the person asking may see comes from auth/viewer.ts. */
export async function getTenant(slug: string) {
  return db.query.tenants.findFirst({ where: eq(tenants.slug, slug) });
}

type Patch = Partial<TenantSettings>;

/**
 * All settings share one column, so a save reads and writes it under a row
 * lock: otherwise two saves at once keep only the later one. Pass a function
 * when the change depends on what is saved now; it may refuse with an error.
 */
async function patchSettings(tenantId: string, change: Patch | ((now: TenantSettings) => Patch | { error: string })): Promise<Result> {
  return db.transaction(async (tx) => {
    // Not "update", which would also hold up incoming messages.
    const [t] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId)).for("no key update");
    if (!t) throw new Error("tenant not found");
    const now = t.settings ?? {};
    const patch = typeof change === "function" ? change(now) : change;
    if ("error" in patch) return { ok: false, error: patch.error };
    await tx.update(tenants).set({ settings: { ...now, ...patch } }).where(eq(tenants.id, tenantId));
    return { ok: true };
  });
}

export async function updateBusiness(tenantId: string, input: {
  businessName?: string; agentName?: string; asrContext?: string;
}): Promise<Result> {
  const businessName = input.businessName?.trim();
  const agentName = input.agentName?.trim();
  if (businessName !== undefined && (businessName.length < 2 || businessName.length > 80)) {
    return { ok: false, error: "Business name should be 2–80 characters." };
  }
  if (agentName !== undefined && (agentName.length < 1 || agentName.length > 30)) {
    return { ok: false, error: "Agent name should be 1–30 characters." };
  }
  const asr = input.asrContext?.trim();
  if (asr && asr.length > 400) return { ok: false, error: "Keep speech hints under 400 characters." };
  await patchSettings(tenantId, {
    ...(businessName !== undefined ? { businessName } : {}),
    ...(agentName !== undefined ? { agentName } : {}),
    ...(input.asrContext !== undefined ? { asrContext: asr || undefined } : {}),
  });
  return { ok: true };
}

export async function upsertStaff(tenantId: string, input: {
  id?: string; name: string; email: string; phone?: string; role?: string; alerts?: boolean; onCall?: boolean;
}, country = "US"): Promise<Result> {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  if (!name) return { ok: false, error: "Name is required." };
  if (!/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(email)) return { ok: false, error: "That email doesn't look right." };
  let phone: string | null = null;
  if (input.phone?.trim()) {
    phone = normalizePhone(input.phone, country);
    if (!phone) return { ok: false, error: `Couldn't read "${input.phone}" as a phone number.` };
  }
  const values = {
    name, email, phone, role: input.role?.trim() || "tech",
    alerts: input.alerts ?? true, onCall: input.onCall ?? false,
  };
  try {
    if (input.id) {
      await db.update(staff).set(values).where(and(eq(staff.id, input.id), eq(staff.tenantId, tenantId)));
    } else {
      await db.insert(staff).values({ tenantId, ...values });
    }
  } catch (err) {
    if (String(err).includes("staff_tenant_email_idx")) return { ok: false, error: `${email} is already on the team.` };
    throw err;
  }
  return { ok: true };
}

export async function removeStaff(tenantId: string, id: string): Promise<Result> {
  await db.delete(staff).where(and(eq(staff.id, id), eq(staff.tenantId, tenantId)));
  return { ok: true };
}

/** A new intake key replaces the old one at once: anything still using it gets 401. */
export async function rotateIntakeKey(tenantId: string): Promise<Result<string>> {
  const key = `lk_${randomBytes(24).toString("base64url")}`;
  await patchSettings(tenantId, { intakeKey: key });
  return { ok: true, value: key };
}

export async function disableIntake(tenantId: string): Promise<Result> {
  await patchSettings(tenantId, { intakeKey: undefined });
  return { ok: true };
}

/** One origin per line or comma. https only, except a local dev server. */
export async function setWebchatOrigins(tenantId: string, raw: string): Promise<Result<string[]>> {
  const origins: string[] = [];
  for (const piece of raw.split(/[\s,]+/).filter(Boolean)) {
    let u: URL;
    try {
      u = new URL(piece);
    } catch {
      return { ok: false, error: `"${piece}" isn't a web address. Use the full form, like https://example.com` };
    }
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(local && u.protocol === "http:")) {
      return { ok: false, error: `${piece} must start with https://` };
    }
    origins.push(u.origin);
  }
  const unique = [...new Set(origins)];
  await patchSettings(tenantId, { webchatOrigins: unique.length ? unique : undefined });
  return { ok: true, value: unique };
}

/** The secret is shown once, when the endpoint is added; after that only its prefix. */
export async function addWebhook(tenantId: string, url: string, events: string[]): Promise<Result<string>> {
  const trimmed = url.trim();
  try {
    await assertPublicHttps(trimmed);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "That URL can't be used." };
  }
  const unknown = events.filter((e) => !(WEBHOOK_EVENTS as readonly string[]).includes(e));
  if (unknown.length) return { ok: false, error: `Unknown event(s): ${unknown.join(", ")}` };
  const secret = `whsec_${randomBytes(24).toString("base64url")}`;
  const saved = await patchSettings(tenantId, ({ webhooks = [] }) => {
    if (webhooks.some((w) => w.url === trimmed)) return { error: "That URL is already registered." };
    if (webhooks.length >= 5) return { error: "Five endpoints at most; remove one first." };
    return { webhooks: [...webhooks, { url: trimmed, secret, events: events.length ? events : undefined }] };
  });
  return saved.ok ? { ok: true, value: secret } : saved;
}

export async function removeWebhook(tenantId: string, url: string): Promise<Result> {
  return patchSettings(tenantId, ({ webhooks = [] }) => ({ webhooks: webhooks.filter((w) => w.url !== url) }));
}

/** Monthly spend per lead source. Blank removes it; nothing negative or absurd. */
export async function setSourceSpend(tenantId: string, raw: Record<string, string>): Promise<Result<Record<string, number>>> {
  const spend: Record<string, number> = {};
  for (const [source, value] of Object.entries(raw)) {
    const v = value.trim().replace(/[$,£\s]/g, "");
    if (!v) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000) return { ok: false, error: `"${value}" for ${source} isn't an amount.` };
    if (!/^[a-z_]{2,40}$/.test(source)) return { ok: false, error: `Unknown source ${source}.` };
    spend[source] = Math.round(n * 100) / 100;
  }
  await patchSettings(tenantId, { sourceSpend: Object.keys(spend).length ? spend : undefined });
  return { ok: true, value: spend };
}

/** Quote follow-ups (features/quotes.ts): off until the owner turns them on. */
export async function setQuoteFollowUps(tenantId: string, on: boolean): Promise<Result> {
  const patch: Partial<QuoteSettings> = { quoteFollowUps: on };
  return patchSettings(tenantId, patch);
}

/** A new calendar feed URL. The old one stops working at once. */
export async function rotateCalendarToken(tenantId: string): Promise<Result<string>> {
  const token = randomBytes(32).toString("base64url");
  await patchSettings(tenantId, { calendarToken: token });
  return { ok: true, value: token };
}

/* ── How the business works ─────────────────────────────────────────────── */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The same lock as patchSettings and savePrices, so saves of what the agent knows go one after another. */
const withTenant = <T>(tenantId: string, work: (tx: Tx) => Promise<T>) => db.transaction(async (tx) => {
  await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for("no key update");
  return work(tx);
});

async function putFact(tx: Tx, tenantId: string, category: string, key: string, value: string) {
  if (!value) {
    await tx.delete(knowledgeFacts).where(and(eq(knowledgeFacts.tenantId, tenantId), eq(knowledgeFacts.category, category), eq(knowledgeFacts.key, key)));
    return;
  }
  await tx.insert(knowledgeFacts).values({ tenantId, category, key, value })
    .onConflictDoUpdate({ target: [knowledgeFacts.tenantId, knowledgeFacts.category, knowledgeFacts.key], set: { value } });
}

export type Place = { id: string; name: string; address: Address; serviceArea: string; hours: BusinessHours[] };

/** What the /settings forms start from. */
export async function loadWorking(tenantId: string): Promise<{ notOffered: string; ways: Way[]; places: Place[] }> {
  const [facts, rows] = await Promise.all([
    db.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, tenantId) }),
    db.query.locations.findMany({ where: eq(locations.tenantId, tenantId), orderBy: (l, { asc }) => [asc(l.name), asc(l.id)] }),
  ]);
  return {
    notOffered: facts.find((f) => f.category === "services" && f.key === "Not offered")?.value ?? "",
    ways: readWays(facts),
    places: rows.map((l) => ({
      id: l.id, name: l.name, serviceArea: l.serviceArea.join(", "), hours: sortHours(l.hours),
      address: { street: l.addressLine1 ?? "", city: l.city ?? "", region: l.region ?? "", postcode: l.postalCode ?? "" },
    })),
  };
}

/** What the business doesn't do. Blank removes the fact. */
export async function setNotOffered(tenantId: string, raw: string): Promise<Result<string>> {
  return withTenant(tenantId, async (tx) => {
    const facts = await tx.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, tenantId) });
    const offered = facts.flatMap((f) => (f.category === "pricing" ? [f.key] : f.category === "services" && f.key === "Offered" ? f.value.split(",") : []));
    const list = readNotDone(raw, offered);
    if ("error" in list) return { ok: false, error: list.error };
    const value = list.items.join(", ");
    await putFact(tx, tenantId, "services", "Not offered", value);
    return { ok: true, value };
  });
}

/** How many customers can be booked at the same time. Blank goes back to one. */
export async function setBookingsAtOnce(tenantId: string, raw: string): Promise<Result> {
  const n = readAtOnce(raw);
  if ("error" in n) return { ok: false, error: n.error };
  return patchSettings(tenantId, { bookingsAtOnce: n.value });
}

const waysNow = async (tx: Tx, tenantId: string) =>
  readWays(await tx.query.knowledgeFacts.findMany({ where: and(eq(knowledgeFacts.tenantId, tenantId), eq(knowledgeFacts.category, WAYS_FACT.category)) }));

/**
 * Where the work happens, and the areas covered by a business that goes to its
 * customers, for each location by id. Once customers no longer come in, a
 * street address saved earlier may be a home, so it is kept only if `share` says so.
 */
export async function setWays(tenantId: string, ways: string[], rawAreas: Record<string, string>, share = false): Promise<Result & { field?: string }> {
  const known = WAY_KEYS.filter((w) => ways.includes(w));
  if (!known.length) return { ok: false, field: "ways", error: "Tick at least one." };
  return withTenant(tenantId, async (tx) => {
    const places = await tx.query.locations.findMany({ where: eq(locations.tenantId, tenantId), orderBy: (l, { asc }) => [asc(l.name), asc(l.id)] });
    const areas: { id: string; items: string[] }[] = [];
    if (known.includes("travel")) {
      if (!places.length) return { ok: false, field: "ways", error: "This business has no location saved yet, so there is nowhere to keep its areas." };
      for (const p of places) {
        // A location the form didn't show keeps what it has.
        if (!Object.hasOwn(rawAreas, p.id)) { areas.push({ id: p.id, items: p.serviceArea }); continue; }
        const list = readList(rawAreas[p.id], "Up to 60 areas, separated by commas.");
        if ("error" in list) return { ok: false, field: `serviceArea.${p.id}`, error: list.error };
        areas.push({ id: p.id, items: list.items });
      }
      if (!areas.some((a) => a.items.length)) return { ok: false, field: `serviceArea.${places[0].id}`, error: "Add at least one town or area." };
    }
    const before = await waysNow(tx, tenantId), street = places.find((p) => p.addressLine1)?.addressLine1;
    if (street && !known.includes("visit") && (!before.length || before.includes("visit")) && !share) {
      return { ok: false, field: "share", error: `The assistant will still give "${street}" to anyone who asks. Tick this if that's fine, or take the street off under Address first.` };
    }
    for (const a of areas) await tx.update(locations).set({ serviceArea: a.items }).where(and(eq(locations.id, a.id), eq(locations.tenantId, tenantId)));
    // Areas saved earlier are left alone: the agent doesn't read them unless the business travels.
    await putFact(tx, tenantId, WAYS_FACT.category, WAYS_FACT.key, waysValue(known));
    // The word /setup gives a booking. One chosen by hand ("viewing") stays.
    if (staysPut(known)) {
      await tx.update(tenants).set({ settings: sql`jsonb_set(${tenants.settings}, '{bookingNoun}', '"appointment"')` })
        .where(and(eq(tenants.id, tenantId), sql`${tenants.settings}->>'bookingNoun' = 'visit'`));
    }
    return { ok: true };
  });
}

/** One location's address. Where customers don't come in, a street is saved only once the owner says it can be given out. */
export async function setAddress(tenantId: string, locationId: string, raw: Address, share = false): Promise<{ ok: true } | { ok: false; errors: Record<string, string> }> {
  return withTenant(tenantId, async (tx) => {
    const ways = await waysNow(tx, tenantId);
    const r = readAddress(raw, ways.includes("visit"));
    if ("errors" in r) return { ok: false, errors: r.errors as Record<string, string> };
    if (r.address.addressLine1 && ways.length && !ways.includes("visit") && !share) {
      return { ok: false, errors: { share: "Customers don't come to you, so check this isn't a home address. Tick the box if the assistant may give it out, or leave the street and postcode blank." } };
    }
    const saved = await tx.update(locations).set(r.address).where(and(eq(locations.id, locationId), eq(locations.tenantId, tenantId))).returning({ id: locations.id });
    return saved.length ? { ok: true } : { ok: false, errors: { street: "This location isn't there any more. Load the page again." } };
  });
}

/** Which voice answers calls. */
export async function setVoice(tenantId: string, id: string): Promise<Result> {
  return patchSettings(tenantId, (now) =>
    VOICES.some((v) => v.id === id) || (id === OWN && now.ownVoice) ? { voice: id } : { error: "Choose one of the voices." });
}

/** A voice made from a recording, used from the next call. Who agreed, and when, is kept with it. */
export async function setOwnVoice(tenantId: string, speaker: number[], agreedBy: string | null): Promise<Result> {
  return patchSettings(tenantId, { voice: OWN, ownVoice: { speaker, agreedAt: new Date().toISOString(), agreedBy } });
}

export async function forgetOwnVoice(tenantId: string): Promise<Result> {
  return patchSettings(tenantId, (now) => ({ ownVoice: undefined, ...(now.voice === OWN ? { voice: undefined } : {}) }));
}
