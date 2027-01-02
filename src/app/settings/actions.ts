"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cancelInvite, invite, newPasswordLink, removeAccess } from "@/server/auth/accounts";
import { getViewer, requireBusiness } from "@/server/auth/viewer";
import {
  addWebhook, disableIntake, removeStaff, removeWebhook, rotateCalendarToken, rotateIntakeKey, setBookingsAtOnce, setAddress, setNotOffered, setSourceSpend, setWays, setWebchatOrigins,
  forgetOwnVoice, setOwnVoice, setVoice, updateBusiness, upsertStaff,
} from "@/server/settings";
import { OWN, speak, voiceFrom } from "@/server/voice/voices";
import type { BusinessHours } from "@/server/db";
import type { Address } from "@/server/core/ways";
import { saveHours, type HoursSaved } from "@/server/features/hours";
import { loadPrices, reviewPrices, savePrices, type PriceEdit, type PriceFailure, type PriceList } from "@/server/features/prices";

import { connectCookie } from "@/server/integrations/calendar-provider";
import { disconnectCalendar, startConnect } from "@/server/integrations/calendar-sync";

/** What a form shows after submitting: an error, or something to copy once. */
export type ActionState = { error?: string; saved?: string; reveal?: string } | undefined;
/** The same for a form with several fields: each error beside its own. */
export type FormState = ActionState | { errors: Record<string, string>; saved?: undefined };

async function tenantOrThrow() {
  return (await requireBusiness("owner")).tenant;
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

export async function connectCalendar(form: FormData): Promise<void> {
  const t = await tenantOrThrow();
  const id = form.get("provider") === "outlook" ? "outlook" : "google";
  const start = startConnect(id, t.id);
  if (!start) redirect("/settings?calendar=not_set_up#calendar");
  (await cookies()).set(connectCookie(id), start.cookie, start.cookieOptions);
  redirect(start.url);
}

export async function disconnectOwnCalendar(): Promise<void> {
  const t = await tenantOrThrow();
  const { left } = await disconnectCalendar(t.id);
  redirect(`/settings${left ? `?calendar=left_${left}` : ""}#calendar`);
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

/* ── Who can sign in ────────────────────────────────────────────────────── */

const joinLink = (token: string) => `${(process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "")}/join/${token}`;

export async function invitePerson(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  const viewer = await getViewer();
  if (!viewer) return { error: "Sign in again." };
  const r = await invite(t.id, String(form.get("email") ?? ""), String(form.get("role") ?? ""), viewer.kind === "account" ? viewer.id : null);
  return r.ok ? done(`Send this link to ${r.email} yourself. It works once, for 7 days, and isn't shown again. Anyone who has it can use it.`, joinLink(r.token)) : { error: r.error };
}

export async function cancelInvitation(form: FormData): Promise<void> {
  const t = await tenantOrThrow();
  await cancelInvite(t.id, String(form.get("id")));
  revalidatePath("/settings");
}

export async function removePerson(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  const viewer = await getViewer();
  const r = await removeAccess(t.id, String(form.get("id")), viewer?.kind === "operator");
  return r.ok ? done("Removed.") : { error: r.error };
}

/** The operator's alone: the person making the link could use it, and that account may open other businesses too. */
export async function newPassword(_: ActionState, form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  if ((await getViewer())?.kind !== "operator") return { error: "Only the operator can do this." };
  const r = await newPasswordLink(t.id, String(form.get("id")));
  return r.ok ? { saved: `Check it really is ${r.email} asking, then send them this. It works once, for a day.`, reveal: joinLink(r.token) } : { error: r.error };
}

export async function chooseVoice(id: string): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await setVoice(t.id, String(id));
  return r.ok ? done("Saved. The next call uses it.") : { error: r.error };
}

/** One line from a call in that voice, as base64 WAV. */
export async function hearVoice(id: string): Promise<string | null> {
  const t = await tenantOrThrow();
  const name = t.settings?.businessName ?? t.name;
  const res = await speak({ voice: String(id), ownVoice: id === OWN ? t.settings?.ownVoice : undefined },
    `Hi, thanks for calling ${name}. Oh no, since last night? Okay, let's get that sorted for you.`).catch(() => null);
  return res?.ok ? Buffer.from(await res.arrayBuffer()).toString("base64") : null;
}

export async function makeVoice(form: FormData): Promise<ActionState> {
  const t = await tenantOrThrow();
  const viewer = await getViewer();
  if (form.get("agreed") !== "yes") return { error: "Tick the box first: the person speaking has to agree." };
  const file = form.get("recording");
  if (!(file instanceof Blob) || file.size === 0) return { error: "Record or choose a file first." };
  if (file.size > 5_000_000) return { error: "That file is too big. A minute of talking is enough." };
  const made = await voiceFrom(new Uint8Array(await file.arrayBuffer()));
  if ("error" in made) return made;
  const r = await setOwnVoice(t.id, made.speaker, viewer?.kind === "account" ? viewer.id : null);
  return r.ok ? done("Saved. The next call uses your voice.") : { error: r.error };
}

export async function forgetVoice(): Promise<ActionState> {
  const t = await tenantOrThrow();
  const r = await forgetOwnVoice(t.id);
  return r.ok ? done("Your voice is deleted.") : { error: r.error };
}
