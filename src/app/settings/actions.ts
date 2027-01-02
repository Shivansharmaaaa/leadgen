"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireOwner } from "@/server/auth/owner";
import {
  addWebhook, disableIntake, getTenant, removeStaff, removeWebhook, rotateCalendarToken, rotateIntakeKey, setBookingsAtOnce, setAddress, setNotOffered, setSourceSpend, setWays, setWebchatOrigins,
  updateBusiness, upsertStaff,
} from "@/server/settings";
import type { BusinessHours } from "@/server/db";
import type { Address } from "@/server/core/ways";
import { saveHours, type HoursSaved } from "@/server/features/hours";
import { loadPrices, reviewPrices, savePrices, type PriceEdit, type PriceFailure, type PriceList } from "@/server/features/prices";

import { CONNECT_COOKIE, connectCookieOptions, googleConfig } from "@/server/integrations/google";
import { disconnectGoogle, startGoogleConnect } from "@/server/integrations/calendar-sync";

/** What a form shows after submitting: an error, or something to copy once. */
export type ActionState = { error?: string; saved?: string; reveal?: string } | undefined;
/** The same for a form with several fields: each error beside its own. */
export type FormState = ActionState | { errors: Record<string, string>; saved?: undefined };

async function tenantOrThrow() {
  await requireOwner();
  const tenant = await getTenant();
  if (!tenant) throw new Error("tenant not found — run npm run seed");
  return tenant;
}

const done = (saved: string, reveal?: string): ActionState => {
  revalidatePath("/settings");
  return { saved, reveal };
};

export async function saveBusiness(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await updateBusiness(t.id, {
    businessName: String(form.get("businessName") ?? ""),
    agentName: String(form.get("agentName") ?? ""),
    asrContext: String(form.get("asrContext") ?? ""),
  });
  return r.ok ? done("Saved.") : { error: r.error };
}

export async function saveNotOffered(text: string): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await setNotOffered(t.id, String(text));
  return r.ok ? done(r.value ? "Saved." : "Saved. Nothing is listed.") : { error: r.error };
}

export async function saveAtOnce(text: string): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await setBookingsAtOnce(t.id, String(text));
  return r.ok ? done("Saved.") : { error: r.error };
}

export async function saveWays(ways: string[], areas: Record<string, string>, share: boolean): Promise<FormState> {
  const t = await tenantOrThrow();
  const clean = Object.fromEntries(Object.entries(areas ?? {}).map(([k, v]) => [k, String(v)]));
  const r = await setWays(t.id, Array.isArray(ways) ? ways : [], clean, share === true);
  return r.ok ? done("Saved.") : { errors: { [r.field ?? "ways"]: r.error } };
}

export async function saveAddress(locationId: string, a: Address, share: boolean): Promise<FormState> {
  const t = await tenantOrThrow();
  const r = await setAddress(t.id, String(locationId), { street: String(a?.street), city: String(a?.city), region: String(a?.region), postcode: String(a?.postcode) }, share === true);
  return r.ok ? done("Saved. The assistant uses this from its next reply.") : { errors: r.errors };
}

export async function saveOpeningHours(locationId: string, hours: BusinessHours[], was: BusinessHours[]): Promise<HoursSaved> {
  const t = await tenantOrThrow();
  const r = await saveHours(t.id, locationId, hours, was);
  if (r.ok) revalidatePath("/settings");
  return r;
}

export async function saveStaff(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await upsertStaff(t.id, {
    id: String(form.get("id") ?? "") || undefined,
    name: String(form.get("name") ?? ""),
    email: String(form.get("email") ?? ""),
    phone: String(form.get("phone") ?? ""),
    role: String(form.get("role") ?? ""),
    alerts: form.get("alerts") === "on",
    onCall: form.get("onCall") === "on",
  }, t.country);
  return r.ok ? done("Saved.") : { error: r.error };
}

export async function deleteStaff(form: FormData): Promise<void> {
  const t = await tenantOrThrow();
  await removeStaff(t.id, String(form.get("id")));
  revalidatePath("/settings");
}

export async function newIntakeKey(_: ActionState): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await rotateIntakeKey(t.id);
  return r.ok ? done("New key created. The old one stops working now.", r.value) : { error: "Couldn't create a key." };
}

export async function turnOffIntake(_: ActionState): Promise<ActionState> {
  const t = await tenantOrThrow();
  await disableIntake(t.id);
  return done("Lead intake is off.");
}

export async function saveOrigins(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await setWebchatOrigins(t.id, String(form.get("origins") ?? ""));
  return r.ok ? done(r.value?.length ? `Allowed: ${r.value.join(", ")}` : "No sites allowed yet.") : { error: r.error };
}

export async function saveWebhook(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await addWebhook(t.id, String(form.get("url") ?? ""), form.getAll("events").map(String));
  return r.ok ? done("Added. Copy the signing secret now; it won't be shown again.", r.value) : { error: r.error };
}

export async function deleteWebhook(form: FormData): Promise<void> {
  const t = await tenantOrThrow();
  await removeWebhook(t.id, String(form.get("url")));
  revalidatePath("/settings");
}

export async function saveSpend(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  const raw: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (k.startsWith("spend:")) raw[k.slice(6)] = String(v);
  const r = await setSourceSpend(t.id, raw);
  return r.ok ? done("Saved. Cost per booked job is on the dashboard.") : { error: r.error };
}

export async function newCalendarLink(_: ActionState): Promise<ActionState> {
  const t = await tenantOrThrow();
  await rotateCalendarToken(t.id);
  return done("New calendar link created. Any old subscription stops updating.");
}

export async function connectGoogleCalendar(): Promise<void> {
  const t = await tenantOrThrow();
  const cfg = googleConfig();
  const start = startGoogleConnect(t.id);
  if (!cfg || !start) redirect("/settings?google=not_set_up#google-calendar");
  (await cookies()).set(CONNECT_COOKIE, start.cookie, connectCookieOptions(cfg));
  redirect(start.url);
}

export async function disconnectGoogleCalendar(): Promise<void> {
  const t = await tenantOrThrow();
  const { revoked } = await disconnectGoogle(t.id);
  redirect(`/settings${revoked ? "" : "?google=still_allowed"}#google-calendar`);
}

/** What a save would change, without saving it. */
export async function checkPriceEdit(edit: PriceEdit) {
  const t = await tenantOrThrow();
  return reviewPrices(t.id, edit);
}

export async function savePriceEdit(edit: PriceEdit): Promise<{ ok: true; list: PriceList } | PriceFailure> {
  const t = await tenantOrThrow();
  const r = await savePrices(t.id, edit);
  if (!r.ok) return r;
  revalidatePath("/settings");
  return { ok: true, list: (await loadPrices(t.id))! };
}

export async function latestPrices(): Promise<PriceList> {
  const t = await tenantOrThrow();
  return (await loadPrices(t.id))!;
}
