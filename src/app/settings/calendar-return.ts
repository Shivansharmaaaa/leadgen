import { NextResponse, type NextRequest } from "next/server";
import { businessFor } from "@/server/auth/viewer";
import { connectCookie, connectCookieOptions, type ProviderId } from "@/server/integrations/calendar-provider";
import { finishConnect, providerOf, syncCalendar } from "@/server/integrations/calendar-sync";

/** The owner can wait this long to land on a page that already shows their calendar. */
const FIRST_SYNC_MS = 6_000;

/** Google and Microsoft send the owner back to /settings/<provider>/callback. */
export async function calendarReturn(provider: ProviderId, req: NextRequest) {
  // The attempt is tied to the business that started it, so switching to
  // another one half way is refused below.
  const business = await businessFor("owner", (name) => req.cookies.get(name)?.value);
  if (!business) return new NextResponse("sign in required", { status: 401 });
  const { tenant } = business;

  const q = req.nextUrl.searchParams;
  const result = await finishConnect(provider, {
    tenantId: tenant.id, cookie: req.cookies.get(connectCookie(provider))?.value,
    state: q.get("state"), code: q.get("code"), error: q.get("error"),
  });
  if (result === "connected") {
    await Promise.race([syncCalendar(tenant.id), new Promise((r) => setTimeout(r, FIRST_SYNC_MS))]);
  }

  const cfg = providerOf({ provider }).config();
  const res = NextResponse.redirect(new URL(`/settings?calendar=${result}#calendar`, cfg?.appUrl ?? req.url), 303);
  res.headers.set("cache-control", "no-store");
  // One answer per attempt.
  if (cfg) res.cookies.set(connectCookie(provider), "", { ...connectCookieOptions(provider, cfg), maxAge: 0 });
  return res;
}
