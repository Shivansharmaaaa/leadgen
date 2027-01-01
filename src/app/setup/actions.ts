"use server";

import { requireOwner } from "@/server/auth/owner";
import { createBusiness, suggestServices, validateSetup, type SetupErrors, type SetupInput } from "@/server/features/onboarding";

/** Every problem so far, plus the services as they would be saved ("89" becomes "$89"). */
export async function checkSetup(input: SetupInput): Promise<{ errors: SetupErrors; services?: SetupInput["services"] }> {
  await requireOwner();
  const v = validateSetup(input);
  return v.ok ? { errors: {}, services: v.plan.services } : { errors: v.errors };
}

export async function suggestFromText(pasted: string): Promise<SetupInput["services"]> {
  await requireOwner();
  return suggestServices(String(pasted));
}

export async function finishSetup(input: SetupInput): Promise<{ errors: SetupErrors } | { slug: string }> {
  await requireOwner();
  const r = await createBusiness(input);
  return r.ok ? { slug: r.slug } : { errors: r.errors };
}
