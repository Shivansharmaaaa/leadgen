import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/server/auth/session";
import { getTenant } from "@/server/settings";
import { CONNECT_COOKIE, connectCookieOptions, googleConfig } from "@/server/integrations/google";
import { finishGoogleConnect, syncCalendar } from "@/server/integrations/calendar-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The owner can wait this long to land on a page that already shows their calendar. */
const FIRST_SYNC_MS = 6_000;

/** GET /settings/google/callback: Google sends the owner back here. */
export async function GET(req: NextRequest) {
  // Middleware guards /settings; this is the second lock, as in server actions.
  const password = process.env.ADMIN_PASSWORD;
  if (password ? !(await verifySession(req.cookies.get(SESSION_COOKIE)?.value, password)) : process.env.NODE_ENV === "production") {
    return new NextResponse("sign in required", { status: 401 });
  }
  const tenant = await getTenant();
  if (!tenant) return new NextResponse("no such business", { status: 404 });

  const q = req.nextUrl.searchParams;
  const result = await finishGoogleConnect({
    tenantId: tenant.id, cookie: req.cookies.get(CONNECT_COOKIE)?.value,
    state: q.get("state"), code: q.get("code"), error: q.get("error"),
  });
  if (result === "connected") {
    await Promise.race([syncCalendar(tenant.id), new Promise((r) => setTimeout(r, FIRST_SYNC_MS))]);
  }

  const cfg = googleConfig();
  const res = NextResponse.redirect(new URL(`/settings?google=${result}#google-calendar`, cfg?.appUrl ?? req.url), 303);
  res.headers.set("cache-control", "no-store");
  // One answer per attempt.
  if (cfg) res.cookies.set(CONNECT_COOKIE, "", { ...connectCookieOptions(cfg), maxAge: 0 });
  return res;
}
