"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireBusiness } from "@/server/auth/viewer";
import { launchReactivation, type LaunchReport } from "@/server/features/campaigns";
import { recordAppointmentOutcome, setLeadOutcome, type Outcome } from "@/server/features/appointment-outcomes";
import { decideQuote, editQuote, recordQuote } from "@/server/features/quotes";
import { resolveCalendarFlag } from "@/server/integrations/calendar-sync";
import { setQuoteFollowUps } from "@/server/settings";

export type LaunchState = { error?: string; report?: LaunchReport } | undefined;

export async function launchCampaign(_: LaunchState, form: FormData): Promise<LaunchState> {
  const { tenant } = await requireBusiness("owner");
  const limit = Number(form.get("limit") ?? 25);
  if (!Number.isFinite(limit) || limit < 1 || limit > 200) return { error: "Choose between 1 and 200 people." };
  const report = await launchReactivation(tenant.id, { limit });
  revalidatePath("/dashboard");
  return { report };
}

export async function closeJob(form: FormData): Promise<void> {
  const { tenant, viewer } = await requireBusiness("staff");
  const outcome = String(form.get("outcome")) as Outcome;
  if (!["completed", "no_show", "cancelled"].includes(outcome)) return;
  await recordAppointmentOutcome(tenant.id, String(form.get("appointmentId")), outcome, `${viewer.label} via dashboard`);
  revalidatePath("/dashboard");
}

export async function calendarChangeDone(form: FormData): Promise<void> {
  const { tenant } = await requireBusiness("staff");
  await resolveCalendarFlag(tenant.id, String(form.get("eventId")));
  revalidatePath("/dashboard");
}

export async function markLead(form: FormData): Promise<void> {
  const { tenant, viewer } = await requireBusiness("staff");
  const outcome = String(form.get("outcome"));
  if (outcome !== "won" && outcome !== "lost") return;
  await setLeadOutcome(tenant.id, String(form.get("leadId")), outcome, `${viewer.label} via dashboard`);
  revalidatePath("/dashboard");
}

/** `id` is the next quote's: it only changes once this one is saved, so sending the form twice saves one. */
export type QuoteState = { id: string; error?: string; saved?: string } | undefined;

export async function saveQuote(_: QuoteState, form: FormData): Promise<QuoteState> {
  const { tenant, viewer } = await requireBusiness("staff");
  const field = (name: string) => String(form.get(name) ?? "");
  const id = field("id");
  const input = { service: field("service"), amount: field("amount"), sentAt: field("sentAt"), validUntil: field("validUntil"), note: field("note") };
  if (form.get("edit")) {
    const r = await editQuote(tenant.id, id, input, `${viewer.label} via dashboard`);
    if (!r.ok) return { id, error: r.error };
    revalidatePath("/dashboard");
    redirect("/dashboard#quotes");
  }
  const [contactId, leadId] = field("customer").split(":");
  const r = await recordQuote(tenant.id, { ...input, id, contactId, leadId }, `${viewer.label} via dashboard`);
  if (!r.ok) return { id, error: r.error };
  revalidatePath("/dashboard");
  return { id: randomUUID(), saved: "Quote added." };
}

export async function markQuote(form: FormData): Promise<void> {
  const { tenant, viewer } = await requireBusiness("staff");
  const outcome = String(form.get("outcome"));
  if (outcome !== "accepted" && outcome !== "declined") return;
  await decideQuote(tenant.id, String(form.get("quoteId")), outcome, `${viewer.label} via dashboard`);
  revalidatePath("/dashboard");
}

export async function switchQuoteFollowUps(form: FormData): Promise<void> {
  const { tenant } = await requireBusiness("owner");
  await setQuoteFollowUps(tenant.id, form.get("on") === "yes");
  revalidatePath("/dashboard");
}
