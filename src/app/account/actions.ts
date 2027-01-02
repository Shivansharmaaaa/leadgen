"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { changePassword } from "@/server/auth/accounts";
import { setAccountCookie, setBusinessCookie } from "@/server/auth/cookies";
import { getViewer, roleIn } from "@/server/auth/viewer";
import { getTenant } from "@/server/settings";

export async function switchBusiness(form: FormData): Promise<void> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  const tenant = await getTenant(String(form.get("business")));
  if (tenant && await roleIn(viewer, tenant.id)) setBusinessCookie(await cookies(), tenant.slug);
  redirect("/dashboard");
}

export type PasswordState = { error?: string; saved?: string } | undefined;

export async function savePassword(_: PasswordState, form: FormData): Promise<PasswordState> {
  const viewer = await getViewer();
  if (viewer?.kind !== "account") redirect("/login");
  const r = await changePassword(viewer.id, String(form.get("current") ?? ""), String(form.get("next") ?? ""));
  if (!r.ok) return { error: r.error };
  setAccountCookie(await cookies(), r.token);
  return { saved: "Changed. Anywhere else you were signed in is now signed out." };
}
