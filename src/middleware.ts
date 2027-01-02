import { NextResponse, type NextRequest } from "next/server";
import { fromAnotherSite, isOperatorOnly, isProtected, SESSION_COOKIE, verifySession } from "@/server/auth/session";

/**
 * Guards the owner-facing surfaces (dashboard, inbox, settings, inbox API).
 *
 * Public by design, each with its own protection: /api/chat (rate limits),
 * /api/leads (intake key), /api/webhooks/* (provider signatures, including
 * Twilio's voice webhook), the chat widget, /api/health and /login. The
 * /voice demo and /api/voice/* are guarded like the dashboard: open in
 * development without a password, behind sign-in once one is set.
 *
 * Two kinds of sign-in. The operator's (ADMIN_PASSWORD) is checked here and
 * opens everything. A person's own account lives in the database, which this
 * can't read, so its cookie only gets past this door: the page, action or
 * route then checks it, and which business it may see (auth/viewer.ts). It
 * never opens what belongs to no one business.
 *
 * Nothing rests on this alone: a fault in Next has let requests skip it, so
 * every page, action and route behind it asks again (accounts:test checks).
 *
 * Without ADMIN_PASSWORD: open in development, refused in production — a
 * deployment that forgot the password must fail closed, not open.
 */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (!isProtected(pathname)) return NextResponse.next();

  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    if (process.env.NODE_ENV !== "production") return NextResponse.next();
    return new NextResponse("ADMIN_PASSWORD is not set, so the dashboard and inbox are closed.", { status: 503 });
  }

  // A cross-site page must not be able to drive the inbox API with the
  // owner's cookie. SameSite=Lax already withholds it; this is the belt.
  if (pathname.startsWith("/api/") && req.method !== "GET") {
    if (fromAnotherSite(req.headers)) {
      return NextResponse.json({ error: "cross-site request refused" }, { status: 403 });
    }
  }

  if (await verifySession(req.cookies.get(SESSION_COOKIE)?.value, password)) return NextResponse.next();

  const account = /^[\w-]{43}$/.test(req.cookies.get("lg_account")?.value ?? "");
  if (account && !isOperatorOnly(pathname)) return NextResponse.next();
  if (account && !pathname.startsWith("/api/")) {
    const home = req.nextUrl.clone();
    home.pathname = "/dashboard";
    home.search = "";
    return NextResponse.redirect(home);
  }

  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "sign in required" }, { status: 401 });
  const login = req.nextUrl.clone();
  login.pathname = "/login";
  login.search = `?next=${encodeURIComponent(pathname + req.nextUrl.search)}`;
  return NextResponse.redirect(login);
}

export const config = {
  matcher: [
    "/dashboard/:path*", "/inbox/:path*", "/settings/:path*", "/setup/:path*", "/results/:path*", "/prospects/:path*", "/audience/:path*", "/demos/:path*", "/voice/:path*", "/account/:path*", "/billing/:path*", "/admin/:path*",
    "/api/inbox/:path*", "/api/voice/:path*",
  ],
};
