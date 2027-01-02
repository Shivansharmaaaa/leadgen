import { NextRequest, NextResponse } from "next/server";
import { ACCOUNT_COOKIE, signOut } from "@/server/auth/accounts";
import { clearAccountCookie } from "@/server/auth/cookies";
import { fromAnotherSite, SESSION_COOKIE } from "@/server/auth/session";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (fromAnotherSite(req.headers)) return new NextResponse("Sign out from our own page.", { status: 403 });
  await signOut(req.cookies.get(ACCOUNT_COOKIE)?.value);
  const res = NextResponse.redirect(new URL("/login", req.url), 303);
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  clearAccountCookie(res.cookies);
  return res;
}
