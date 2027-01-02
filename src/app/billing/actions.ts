"use server";

import { redirect } from "next/navigation";
import { requireBusiness } from "@/server/auth/viewer";
import { manageSubscription, startSubscription } from "@/server/features/billing";

export type BillingState = { error: string } | undefined;

export async function startPaying(_: BillingState, form: FormData): Promise<BillingState> {
  const { tenant } = await requireBusiness("owner");
  const r = await startSubscription(tenant, { amount: Number(form.get("amount")), quantity: Number(form.get("quantity")), trialDays: Number(form.get("trialDays")) });
  if (!r.ok) return { error: r.error };
  redirect(r.url);
}

export async function managePaying(_: BillingState): Promise<BillingState> {
  const { tenant } = await requireBusiness("owner");
  const r = await manageSubscription(tenant.id);
  if (!r.ok) return { error: r.error };
  redirect(r.url);
}
