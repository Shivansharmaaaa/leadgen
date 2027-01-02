import { NextResponse } from "next/server";
import { ACCOUNT_COOKIE, signIn, signOut } from "@/server/auth/accounts";
import { clearAccountCookie, setAccountCookie } from "@/server/auth/cookies";
import { addressOf, clearTries, mayTry } from "@/server/auth/throttle";
import { createSession, fromAnotherSite, passwordMatches, safeNext, SESSION_COOKIE, SESSION_TTL_SECONDS } from "@/server/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Form post from /login. With an email it is a person's own account; without
 * one it is the operator. A wrong password costs a second, to blunt guessing.
 */
export async function POST(req: Request) {
  // Or another site could sign someone in to an account of its own, and read what they then type.
  if (fromAnotherSite(req.headers)) return new NextResponse("Sign in from our own page.", { status: 403 });
  const form = await req.formData();
  const given = String(form.get("password") ?? "");
  const email = form.get("email");
  const next = safeNext(String(form.get("next") ?? ""));
  const operator = email === null;
  const back = (error: string) => NextResponse.redirect(
    new URL(`/login?error=${error}&next=${encodeURIComponent(next)}${operator ? "&operator=1" : ""}`, req.url), 303);
  const old = req.headers.get("cookie")?.match(new RegExp(`(?:^|; )${ACCOUNT_COOKIE}=([\\w-]+)`))?.[1];

  if (!operator) {
    const r = await signIn(String(email), given);
    if (!r.ok) {
      await new Promise((done) => setTimeout(done, 1000));
      return back("no-match");
    }
    await signOut(old);
    const res = NextResponse.redirect(new URL(next, req.url), 303);
    setAccountCookie(res.cookies, r.token);
    return res;
  }

  const password = process.env.ADMIN_PASSWORD;
  if (!password) return back("not-configured");
  const address = addressOf(req);
  if (!(await mayTry(address))) return back("too-many");
  if (!(await passwordMatches(given, password))) {
    await new Promise((r) => setTimeout(r, 1000));
    return back("wrong-password");
  }
  await clearTries(address);
  await signOut(old);
  // Their own front page, unless they were on the way somewhere.
  const res = NextResponse.redirect(new URL(next === "/dashboard" ? "/admin" : next, req.url), 303);
  res.cookies.set(SESSION_COOKIE, await createSession(password), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
    path: "/", maxAge: SESSION_TTL_SECONDS,
  });
  if (old) clearAccountCookie(res.cookies);
  return res;
}
