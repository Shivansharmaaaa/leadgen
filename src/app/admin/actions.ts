"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { setBusinessCookie } from "@/server/auth/cookies";
import { getViewer } from "@/server/auth/viewer";
import { getTenant } from "@/server/settings";

const PLACES = ["dashboard", "inbox", "settings"];

/** Open one business's own pages as the operator, the way its switcher does. */
export async function openBusiness(form: FormData): Promise<void> {
  if ((await getViewer())?.kind !== "operator") redirect("/login");
  const tenant = await getTenant(String(form.get("business")));
  if (!tenant) redirect("/admin");
  setBusinessCookie(await cookies(), tenant.slug);
  const to = String(form.get("to"));
  redirect(`/${PLACES.includes(to) ? to : "dashboard"}`);
}
