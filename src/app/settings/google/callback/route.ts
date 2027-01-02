import { NextResponse, type NextRequest } from "next/server";
import { businessFor } from "@/server/auth/viewer";
import { CONNECT_COOKIE, connectCookieOptions, googleConfig } from "@/server/integrations/google";
import { finishGoogleConnect, syncCalendar } from "@/server/integrations/calendar-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The owner can wait this long to land on a page that already shows their calendar. */
const FIRST_SYNC_MS = 6_000;

/** GET /settings/google/callback: Google sends the owner back here. */
export async function GET(req: NextRequest) {
  // The attempt is tied to the business that started it, so switching to
  // another one half way is refused below.
  const business = await businessFor("owner", (name) => req.cookies.get(name)?.value);
  if (!business) return new NextResponse("sign in required", { status: 401 });
  const { tenant } = business;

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
