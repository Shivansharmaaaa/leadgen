"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { acceptInvite } from "@/server/auth/accounts";
import { setAccountCookie, setBusinessCookie } from "@/server/auth/cookies";

export type JoinState = { error: string } | undefined;

/** Public: the link and the password are what let someone in. */
export async function join(_: JoinState, form: FormData): Promise<JoinState> {
  const r = await acceptInvite(String(form.get("token") ?? ""), String(form.get("password") ?? ""));
  if (!r.ok) return { error: r.error };
  const jar = await cookies();
  setAccountCookie(jar, r.token);
  if (r.slug) setBusinessCookie(jar, r.slug);
  redirect("/dashboard");
}
