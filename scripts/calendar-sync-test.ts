import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { addDays } from "date-fns";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { and, eq, like, sql } from "drizzle-orm";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest, NextResponse } from "next/server";
import {
  db, appointments, calendarConnections, calendarLinks, contacts, conversations, events, jobs, locations, staff, tenants,
} from "@/server/db";
import { config as middlewareConfig, middleware } from "@/middleware";
import { GET as callback } from "@/app/settings/google/callback/route";
import { POST as login } from "@/app/api/auth/login/route";
import { executeTool } from "@/server/agent/tools";
import { createSession, SESSION_COOKIE } from "@/server/auth/session";
import { recordAppointmentOutcome } from "@/server/features/appointment-outcomes";
import { buildDigest } from "@/server/features/digest";
import { eraseContact } from "@/server/features/erasure";
import { eventIdFor, slotFreeInCalendar } from "@/server/integrations/calendar-busy";
import {
  calendarFlags, calendarStatus, disconnectCalendar, finishConnect, resolveCalendarFlag, startConnect, syncCalendar, syncDueCalendars,
} from "@/server/integrations/calendar-sync";
import { connectCookie, connectCookieOptions } from "@/server/integrations/calendar-provider";
import { googleConfig, pointAtTestServer, SCOPE } from "@/server/integrations/google";
import { seal, unseal } from "@/server/integrations/secrets";
import { keepCalendarsSynced } from "@/server/jobs/worker";
import { MockGoogle, type Account } from "./mock-google";
import { testSlug } from "./test-tenant";

/**
 * Google Calendar sync against a mock Google on 127.0.0.1. Nothing here can
 * reach the internet: any other address is refused before a name is looked up.
 *
 *   npm run calendar-sync:test
 */
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.ADMIN_PASSWORD;
process.env.LLM_PROVIDER = "scripted";
const CLIENT = { id: "test-client", secret: "test-client-secret" };
const SETTINGS = {
  GOOGLE_CLIENT_ID: CLIENT.id, GOOGLE_CLIENT_SECRET: CLIENT.secret,
  TOKEN_ENCRYPTION_KEY: "only-for-this-test-0123456789abcdef", APP_URL: "http://localhost:3100",
};
const setUp = () => Object.assign(process.env, SETTINGS);

const realFetch = globalThis.fetch;
let strayRequests = 0;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1") { strayRequests++; return Promise.reject(new Error(`refused: ${url.hostname}`)); }
  return realFetch(input, init);
};

/** Everything logged, to check afterwards that no token is in it. */
const logged: string[] = [];
for (const k of ["error", "warn"] as const) console[k] = (...a: unknown[]) => { logged.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(" ")); };

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail !== "" && !ok ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (!ok) failures++;
}

const TZ = "America/New_York";
const day = (n: number, tz = TZ) => formatInTimeZone(addDays(new Date(), n), tz, "yyyy-MM-dd");
const at = (date: string, hhmm: string, tz = TZ) => fromZonedTime(`${date}T${hhmm}:00`, tz);
const timed = (date: string, from: string, to: string, tz = TZ) => ({ start: { dateTime: at(date, from, tz).toISOString() }, end: { dateTime: at(date, to, tz).toISOString() } });
const offset = (d: Date, tz = TZ) => formatInTimeZone(d, tz, "yyyy-MM-dd'T'HH:mm:ssXXX");

type Shop = Awaited<ReturnType<typeof shop>>;
async function shop(slug: string, tz = TZ) {
  const [tenant] = await db.insert(tenants).values({ name: "Test Plumbing", slug, country: "US", timezone: tz, settings: { businessName: "Test Plumbing" } }).returning();
  const [location] = await db.insert(locations).values({
    tenantId: tenant.id, name: "Main", timezone: tz, hours: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day: d, open: "09:00", close: "13:00" })),
  }).returning();
  const customer = async (name: string, phone: string) => {
    const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: name, primaryPhone: phone }).returning();
    const [convo] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel: "sms" }).returning();
    return { tenant, location, contactId: contact.id, conversationId: convo.id };
  };
  const ctx = await customer("Dana Example", "+16175550701");
  return {
    tenant, ctx, customer, tz,
    /** Start times offered that day, as "09:00". */
    open: async (date: string) => {
      const r = await executeTool(ctx, "check_availability", { service: "Repair", from_date: date, days: 1, duration_minutes: 60 }) as { slots?: { starts_at: string }[] };
      return (r.slots ?? []).map((s) => s.starts_at.slice(11, 16)).join(" ");
    },
    book: async (date: string, hhmm: string, who = ctx) => executeTool(who, "book_appointment", { service: "Repair", starts_at: offset(at(date, hhmm, tz), tz), duration_minutes: 60 }),
  };
}
const ALL = "09:00 09:30 10:00 10:30 11:00 11:30 12:00";
const TAKEN = "that slot was just taken — call check_availability again";

const row = async (s: Shop) => (await db.query.calendarConnections.findFirst({ where: eq(calendarConnections.tenantId, s.tenant.id) }))!;
const appt = async (id: unknown) => (await db.query.appointments.findFirst({ where: eq(appointments.id, String(id)) }))!;
const link = async (id: unknown) => db.query.calendarLinks.findFirst({ where: eq(calendarLinks.eventId, eventIdFor(String(id))) });
/** A minute later, as the worker sees it. */
async function sync(s: Shop) {
  await db.update(calendarConnections).set({ nextSyncAt: new Date(0) }).where(eq(calendarConnections.tenantId, s.tenant.id));
  return syncCalendar(s.tenant.id);
}
async function connect(google: MockGoogle, s: Shop, account: Account) {
  const { url, cookie } = startConnect("google", s.tenant.id)!;
  return finishConnect("google", { tenantId: s.tenant.id, cookie, state: new URL(url).searchParams.get("state"), code: google.consent(url, account), error: null });
}
const ours = (a: Account, id: unknown) => a.events.get(eventIdFor(String(id)));
const startOf = (a: Account, id: unknown) => new Date(ours(a, id)!.start.dateTime!).getTime();
const alerts = (s: Shop) => db.query.jobs.findMany({ where: and(eq(jobs.tenantId, s.tenant.id), eq(jobs.type, "staff_alert")) });

async function main() {
  const base = await testSlug("calendar-sync-test");
  await db.delete(tenants).where(like(tenants.slug, `${base}%`));
  const google = await new MockGoogle(CLIENT).start();
  const asked = async (work: () => Promise<unknown>) => { const n = google.seen.length; await work(); return google.seen.slice(n); };

  try {
    /* ── */ console.log("\nNot set up");
    const a = await shop(`${base}-a`);
    for (const k of Object.keys(SETTINGS)) if (k !== "APP_URL") delete process.env[k];
    process.env.TENANT_SLUG = a.tenant.slug;
    check("settings say it isn't set up, and there is nothing to start",
      (await calendarStatus(a.tenant.id)).state === "not_set_up" && startConnect("google", a.tenant.id) === null);
    check("every slot is offered as before", (await a.open(day(2))) === ALL, await a.open(day(2)));
    check("booking works as before", (await a.book(day(2), "09:00")).ok === true);
    check("a visit to the return address says so and changes nothing",
      (await callback(new NextRequest("http://localhost:3100/settings/google/callback?code=x&state=y"))).headers.get("location")!.includes("calendar=not_set_up") && !(await row(a)));
    setUp(); process.env.TOKEN_ENCRYPTION_KEY = "short";
    check("a key too short to protect anything counts as not set up", googleConfig() === null);
    setUp();
    check("with the keys it is ready to connect", (await calendarStatus(a.tenant.id)).state === "disconnected");

    /* ── */ console.log("\nThe test address can't be used for anything else");
    const refused = (f: () => void) => { try { f(); return false; } catch { return true; } };
    check("only this machine is accepted", ["https://evil.example", "http://127.0.0.1.evil.example:80", "http://localhost:9000", "http://127.0.0.1:80@evil.example", "http://10.0.0.5:9000"]
      .every((o) => refused(() => pointAtTestServer(o))));
    const env = process.env as Record<string, string | undefined>;
    env.NODE_ENV = "production";
    check("and not even that in production", refused(() => pointAtTestServer(google.origin)));
    delete env.NODE_ENV;
    check("until then the owner is sent to Google itself", new URL(startConnect("google", a.tenant.id)!.url).origin === "https://accounts.google.com");
    pointAtTestServer(google.origin);

    /* ── */ console.log("\nConnecting");
    const mail = google.account("owner@shop.example");
    const b = await shop(`${base}-b`);
    const started = startConnect("google", a.tenant.id)!;
    const q = new URL(started.url).searchParams;
    check("asks for one permission: events on calendars they own", q.get("scope") === SCOPE && SCOPE.endsWith("/calendar.events.owned"));
    check("uses PKCE, offline access and our own return address", q.get("code_challenge_method") === "S256" && q.get("code_challenge")!.length === 43 &&
      q.get("access_type") === "offline" && q.get("redirect_uri") === "http://localhost:3100/settings/google/callback");
    check("the cookie doesn't show the state or the business", !started.cookie.includes(q.get("state")!) && !started.cookie.includes(a.tenant.id));
    const back = (o: { tenantId?: string; cookie?: string; state?: string | null; code?: string | null; error?: string | null }) => finishConnect("google", {
      tenantId: a.tenant.id, cookie: started.cookie, state: q.get("state"), code: "stolen", error: null, ...o });
    const forged = await asked(async () => {
      check("no cookie: refused", (await back({ cookie: undefined })) === "expired");
      check("someone else's state: refused", (await back({ state: "x".repeat(43) })) === "expired");
      check("no state: refused", (await back({ state: null })) === "expired");
      check("an altered cookie: refused", (await back({ cookie: `${started.cookie.slice(0, -4)}AAAA` })) === "expired");
      check("started by one business, returned to another: refused", (await back({ tenantId: b.tenant.id })) === "expired");
      const clock = Date.now; Date.now = () => clock() + 11 * 60_000;
      check("eleven minutes later: refused", (await back({})) === "expired"); Date.now = clock;
    });
    check("none of those reached Google, and nobody is connected", forged.length === 0 && !(await row(a)) && !(await row(b)));
    check("saying no at Google connects nothing", (await back({ code: null, error: "access_denied" })) === "declined" && !(await row(a)));
    check("the wrong PKCE verifier is refused by Google", (await back({ code: google.consent(startConnect("google", a.tenant.id)!.url, mail) })) === "failed" && !(await row(a)));
    const untick = google.consent(started.url, mail, { scope: "openid" });
    check("unticking the calendar permission is noticed, and the access handed back", (await back({ code: untick })) === "not_ticked" && !(await row(a)) && mail.accessTokens.size === 0);

    const ret = (cookie: string, state: string, code: string, session?: string) => new NextRequest(
      `http://localhost:3100/settings/google/callback?state=${state}&code=${code}`,
      { headers: { cookie: `${connectCookie("google")}=${cookie}${session ? `; ${SESSION_COOKIE}=${session}` : ""}` } });
    process.env.ADMIN_PASSWORD = "test-password-1";
    const code = google.consent(started.url, mail);
    check("not signed in: the return route itself refuses", (await callback(ret(started.cookie, q.get("state")!, code))).status === 401 && !(await row(a)));
    const done = await callback(ret(started.cookie, q.get("state")!, code, await createSession("test-password-1")));
    check("signed in: connected, and back on settings", done.status === 303 && done.headers.get("location") === "http://localhost:3100/settings?calendar=connected#calendar", done.headers.get("location"));
    check("the cookie is used up, and the page isn't cached", /lg_google=;.*Max-Age=0/i.test(done.headers.get("set-cookie") ?? "") && done.headers.get("cache-control") === "no-store");
    const saved = await row(a);
    const secrets = [...mail.refreshTokens, ...mail.accessTokens];
    check("tokens are encrypted in the database", secrets.length > 0 && !secrets.some((t) => JSON.stringify(saved).includes(t)) && secrets.includes(unseal(saved.refreshToken, a.tenant.id)!));
    check("a token moved to another business's row doesn't open", unseal(saved.refreshToken, b.tenant.id) === null);
    check("an altered one doesn't either", unseal(`${saved.refreshToken.slice(0, -3)}AAA`, a.tenant.id) === null && unseal(seal("x", "t"), "t") === "x");
    const status = await calendarStatus(a.tenant.id);
    check("settings show which calendar, and nothing secret", status.state === "connected" && status.name === "owner@shop.example" && status.lastSyncedAt !== null &&
      !/ya29|1\/\/|v1\./.test(JSON.stringify(status)), status);
    check("the booking made before connecting is now in the calendar", mail.live().length === 1);

    /* ── */ console.log("\nComing back from Google: cookies and the gate");
    const shown = new NextResponse(); shown.cookies.set(connectCookie("google"), "x", connectCookieOptions("google", googleConfig()!));
    check("the connect cookie is Lax and HttpOnly, and only for this path", /SameSite=lax/i.test(shown.headers.get("set-cookie")!) && /HttpOnly/i.test(shown.headers.get("set-cookie")!) &&
      /Path=\/settings\/google/.test(shown.headers.get("set-cookie")!), shown.headers.get("set-cookie"));
    check("and Secure on https", connectCookieOptions("google", { ...googleConfig()!, appUrl: "https://app.example" }).secure === true);
    const form = new FormData(); form.set("password", "test-password-1");
    const session = (await login(new Request("http://localhost:3100/api/auth/login", { method: "POST", body: form }))).headers.get("set-cookie") ?? "";
    check("the sign-in cookie is Lax, not Strict, so it comes along when Google sends them back", /SameSite=lax/i.test(session), session.replace(/lg_session=[^;]*/, "lg_session=…"));
    const url = "/settings/google/callback?code=c&state=s";
    check("middleware covers the return address", unstable_doesMiddlewareMatch({ config: middlewareConfig, url }) && !unstable_doesMiddlewareMatch({ config: middlewareConfig, url: "/privacy" }));
    const gate = await middleware(new NextRequest(`http://localhost:3100${url}`));
    check("not signed in: sent to sign in, and back here after", gate.headers.get("location") === `http://localhost:3100/login?next=${encodeURIComponent(url)}`, gate.headers.get("location"));
    const pass = await middleware(new NextRequest(`http://localhost:3100${url}`, { headers: { cookie: `${SESSION_COOKIE}=${await createSession("test-password-1")}` } }));
    check("signed in: let through", pass.headers.get("x-middleware-next") === "1");
    delete process.env.ADMIN_PASSWORD;

    /* ── */ console.log("\nBusy times");
    const d = (n: number) => day(n);
    mail.add({ ...timed(d(3), "09:30", "10:30") });
    mail.add({ ...timed(d(3), "11:30", "12:00"), transparency: "transparent" });
    mail.add({ ...timed(d(3), "12:00", "13:00"), attendees: [{ self: true, responseStatus: "declined" }] });
    mail.add({ ...timed(d(3), "12:00", "13:00"), status: "cancelled" });
    mail.add({ start: { date: d(3) }, end: { date: d(4) }, eventType: "birthday" });
    mail.add({ start: { date: d(3) }, end: { date: d(4) }, eventType: "workingLocation" });
    mail.add({ start: { date: d(4) }, end: { date: d(6) } });
    mail.add({ start: { date: d(6) }, end: { date: d(7) }, transparency: "transparent" });
    mail.add({ start: { dateTime: offset(at(d(7), "09:00"), "Asia/Tokyo") }, end: { dateTime: offset(at(d(7), "10:00"), "Asia/Tokyo") } });
    mail.add({ ...timed(d(8), "09:00", "13:00"), repeats: [d(8), d(15)].map((x) => ({ dateTime: at(x, "09:00").toISOString() })) });
    google.pageSize = 3;
    const asks = await asked(() => sync(a));
    google.pageSize = 2500;
    check("a long calendar is read to the last page", asks.filter((r) => r.method === "GET" && !r.query.has("pageToken")).length === 1 && asks.length >= 3);
    check("a busy hour is not offered; free, declined, deleted, birthday and working-location ones are", (await a.open(d(3))) === "10:30 11:00 11:30 12:00", await a.open(d(3)));
    check("a two-day holiday blocks both days and not the next", (await a.open(d(4))) === "" && (await a.open(d(5))) === "" && (await a.open(d(6))) === ALL);
    check("an event written in Tokyo time blocks the right New York hour", (await a.open(d(7))) === "10:00 10:30 11:00 11:30 12:00", await a.open(d(7)));
    check("every occurrence of a repeating event blocks", (await a.open(d(8))) === "" && (await a.open(d(15))) === "" && (await a.open(d(14))) === ALL);
    check("titles and guests are never asked for or stored", asks.every((r) => !/summary|description|email|location/.test(r.query.get("fields")!.replace(/^summary,/, ""))) &&
      !JSON.stringify(await row(a)).includes("Private"));
    const live = await asked(() => a.open(d(3)));
    check("offering times asks Google nothing: it reads what the last sync saved", live.length === 0);

    // An all-day event on the days that are 23 and 25 hours long.
    for (const [what, zone, month, nth] of [["back in New York", TZ, 11, 1], ["forward in New York", TZ, 3, 2], ["back in London", "Europe/London", 10, -1], ["forward in London", "Europe/London", 3, -1]] as const) {
      const change = nextSunday(month, nth);
      const s = await shop(`${base}-dst-${randomUUID().slice(0, 8)}`, zone);
      const acc = google.account(`${randomUUID()}@dst.example`, zone);
      const [before, , after] = [-1, 0, 1].map((n) => addDays(new Date(change), n).toISOString().slice(0, 10));
      const clock = Date.now, soon = new Date(change).getTime() - 20 * 86400_000 - clock();
      acc.add({ start: { date: change }, end: { date: after } });
      acc.add(timed(after, "09:00", "10:00", zone));
      await connect(google, s, acc);
      await shiftClock(soon, async () => { await sync(s); });
      check(`clocks go ${what}: all day blocks exactly that day, and 9am the next day is 9am`,
        (await s.open(before)) === ALL && (await s.open(change)) === "" && (await s.open(after)) === "10:00 10:30 11:00 11:30 12:00",
        [await s.open(before), await s.open(change), await s.open(after)]);
    }

    /* ── */ console.log("\nChecked again at the moment of booking");
    mail.add(timed(d(9), "09:00", "10:00")); // after the last sync
    check("the slot was still being offered", (await a.open(d(9))).startsWith("09:00"));
    const late = await a.book(d(9), "09:00");
    check("but booking it is refused, in the words the agent already knows", late.ok === false && late.error === TAKEN, late);
    check("and it isn't offered again", (await a.open(d(9))).startsWith("10:00"), await a.open(d(9)));
    check("refusing a slot books nothing", !(await db.query.appointments.findFirst({ where: and(eq(appointments.tenantId, a.tenant.id), eq(appointments.startsAt, at(d(9), "09:00"))) })));
    const gone = mail.add(timed(d(9), "11:00", "12:00")); await sync(a); mail.edit(gone.id, { status: "cancelled" });
    check("an event removed since the last sync doesn't stop a booking", (await a.book(d(9), "11:00")).ok === true);

    /* ── */ console.log("\nBookings reach Google once");
    const one = await a.book(d(10), "09:00");
    await db.update(appointments).set({ notes: "For Leo." }).where(eq(appointments.id, String(one.appointment_id)));
    const due = await row(a);
    check("a booking makes the sync due at once", due.nextSyncAt.getTime() <= Date.now());
    await syncCalendar(a.tenant.id);
    const e1 = ours(mail, one.appointment_id)!;
    check("it is in the calendar at the right time, with who and how to reach them", startOf(mail, one.appointment_id) === at(d(10), "09:00").getTime() &&
      new Date(e1.end.dateTime!).getTime() === at(d(10), "10:00").getTime() && e1.summary === "Repair — Leo (Dana Example)" && e1.description!.includes("+16175550701"), e1);
    const quiet = await asked(() => sync(a));
    check("with nothing new, a sync only reads", quiet.every((r) => r.method === "GET") && quiet.length === 1, quiet.map((r) => r.method + r.path));
    check("our own event doesn't count as the owner being busy", !(await row(a)).busy.some(([s]) => s === at(d(10), "09:00").getTime()));
    const mine = await a.book(d(10), "09:00");
    check("the same customer asking again is told it's theirs", mine.ok === true && mine.already_booked === true);

    const two = await a.book(d(10), "10:00");
    google.fault = (r) => (r.method === "POST" ? "lost" : null);
    await syncCalendar(a.tenant.id);
    google.fault = null;
    check("the answer to an add is lost: the event exists and we don't know", Boolean(ours(mail, two.appointment_id)) && (await link(two.appointment_id))?.pushed === null);
    await sync(a);
    check("the retry finds it instead of adding a second", mail.live().filter((e) => new Date(e.start.dateTime ?? 0).getTime() === at(d(10), "10:00").getTime()).length === 1 &&
      Boolean((await link(two.appointment_id))?.pushed));

    const three = await a.book(d(10), "11:00");
    await killedMidAdd(google, a.tenant.id);
    check("a worker killed between Google adding it and us noting it", Boolean(ours(mail, three.appointment_id)) && (await link(three.appointment_id))?.pushed === null);
    check("leaves the calendar held, so no one else jumps in", (await sync(a)) === false);
    await db.update(calendarConnections).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(calendarConnections.tenantId, a.tenant.id));
    await sync(a);
    check("and when the hold runs out the next pass finishes, with one event", mail.live().filter((e) => new Date(e.start.dateTime ?? 0).getTime() === at(d(10), "11:00").getTime()).length === 1 &&
      Boolean((await link(three.appointment_id))?.pushed));

    const four = await a.book(d(11), "09:00");
    await db.update(calendarConnections).set({ nextSyncAt: new Date(0) }).where(eq(calendarConnections.tenantId, a.tenant.id));
    google.delayMs = 50;
    const racing = await asked(() => Promise.all([syncCalendar(a.tenant.id), syncCalendar(a.tenant.id), syncCalendar(a.tenant.id)]));
    google.delayMs = 0;
    check("three workers at once: one syncs it", racing.filter((r) => r.method === "POST").length === 1 && Boolean(ours(mail, four.appointment_id)));

    mail.edit(eventIdFor(String(one.appointment_id)), { summary: "Repair, bring the long ladder" });
    await db.update(appointments).set({ startsAt: at(d(12), "10:00"), endsAt: at(d(12), "11:00") }).where(eq(appointments.id, String(one.appointment_id)));
    await sync(a);
    check("a rescheduled booking moves its event, and keeps the owner's own title", startOf(mail, one.appointment_id) === at(d(12), "10:00").getTime() &&
      ours(mail, one.appointment_id)!.summary === "Repair, bring the long ladder");
    await db.update(appointments).set({ status: "pending", rescheduleRequestedAt: new Date() }).where(eq(appointments.id, String(four.appointment_id)));
    await sync(a);
    check("a customer waiting for a new time shows as tentative", ours(mail, four.appointment_id)!.status === "tentative");

    await recordAppointmentOutcome(a.tenant.id, String(two.appointment_id), "cancelled", "test");
    check("a cancelled slot is offered again before Google even knows", (await a.open(d(10))).includes("10:00"));
    check("and can be booked while its old event is still there", await slotFreeInCalendar(a.tenant.id, at(d(10), "10:00"), at(d(10), "11:00"), TZ));
    await syncCalendar(a.tenant.id);
    check("then its event goes", ours(mail, two.appointment_id)!.status === "cancelled");
    check("and is not deleted twice", (await asked(() => sync(a))).every((r) => r.method === "GET"));

    /* ── */ console.log("\nGoogle slow, down or refusing");
    google.fault = () => "hang";
    let t0 = Date.now();
    const slow = await a.book(d(13), "09:00");
    check("Google hanging: the booking still goes through, in about a second", slow.ok === true && Date.now() - t0 < 1500, `${Date.now() - t0}ms`);
    google.fault = () => ({ status: 503, reason: "backendError" });
    await syncCalendar(a.tenant.id);
    check("Google down: noted, and tried again later", (await row(a)).failures === 1 && (await row(a)).nextSyncAt.getTime() > Date.now() && (await row(a)).status === "connected");
    check("the owner is told in plain words", /isn't answering/.test((await calendarStatus(a.tenant.id)).problem ?? ""));
    t0 = Date.now();
    const calls = await asked(async () => { check("bookings carry on", (await a.book(d(13), "10:00")).ok === true); });
    check("without asking a Google known to be down", calls.length === 0 && Date.now() - t0 < 700, `${calls.length} requests, ${Date.now() - t0}ms`);
    check("and the last known busy times still hold", (await a.open(d(8))) === "" && (await a.book(d(8), "09:00")).error === TAKEN);
    await sync(a); await sync(a);
    const f3 = await row(a);
    check("each failure waits longer", f3.failures === 3 && f3.nextSyncAt.getTime() - Date.now() > 3.5 * 60_000);
    // While we couldn't look, the owner filled one of those hours.
    mail.add(timed(d(13), "10:00", "11:00"));
    google.fault = null;
    await sync(a);
    const ok = await row(a);
    check("back up: both bookings arrive and the trouble clears", ok.failures === 0 && ok.lastError === null &&
      mail.live().filter((e) => e.id.startsWith("lg") && formatInTimeZone(new Date(e.start.dateTime!), TZ, "yyyy-MM-dd") === d(13)).length === 2);
    const clash = (await calendarFlags(a.tenant.id)).filter((f) => f.flag === "clash");
    check("the booking that turned out to clash is flagged to the owner, and kept", clash.length === 1 && clash[0].from.getTime() === at(d(13), "10:00").getTime());
    check("and texted to the team, once", (await alerts(a)).filter((j) => /clashes/.test(String(j.payload.reason))).length === 1);
    google.fault = () => ({ status: 403, reason: "rateLimitExceeded" });
    await sync(a);
    check("rate limited is a wait, not a lost connection", (await row(a)).status === "connected" && (await row(a)).failures === 1);
    google.fault = null;
    const bad = await a.book(d(14), "09:00"), good = await a.book(d(14), "10:00");
    google.fault = (r) => (r.method === "POST" && r.body.includes(eventIdFor(String(bad.appointment_id))) ? { status: 400, reason: "invalid" } : null);
    await sync(a);
    check("one booking Google won't take doesn't hold up the next, and the owner sees it", !ours(mail, bad.appointment_id) && Boolean(ours(mail, good.appointment_id)) &&
      /refused one/.test((await calendarStatus(a.tenant.id)).problem ?? "") && (await row(a)).failures === 0);
    google.fault = null;
    await sync(a);
    check("and it is retried", Boolean(ours(mail, bad.appointment_id)));

    /* ── */ console.log("\nThe owner moves or deletes a booking in Google");
    await db.insert(staff).values({ tenantId: a.tenant.id, name: "Owner", email: "owner@shop.example", phone: "+16175550799" });
    await db.update(tenants).set({ settings: { ...a.tenant.settings, webhooks: [{ url: "https://crm.example/hook", secret: "s" }] } }).where(eq(tenants.id, a.tenant.id));
    const mv = await a.book(d(16), "09:00"); await syncCalendar(a.tenant.id);
    const mvId = eventIdFor(String(mv.appointment_id));
    await db.delete(jobs).where(eq(jobs.tenantId, a.tenant.id));
    mail.edit(mvId, timed(d(17), "11:00", "12:30"));
    check("until it syncs, the new time can't be given away", (await a.book(d(17), "11:00", await a.customer("Someone Else", "+16175550702"))).error === TAKEN);
    await sync(a);
    const moved = await appt(mv.appointment_id);
    check("the booking follows, with its new length", moved.startsAt.getTime() === at(d(17), "11:00").getTime() && moved.endsAt.getTime() === at(d(17), "12:30").getTime() && moved.status === "confirmed");
    check("the old time is open again, the new one isn't", (await a.open(d(16))) === ALL && (await a.open(d(17))) === "09:00 09:30 10:00", await a.open(d(17)));
    const [flag] = (await calendarFlags(a.tenant.id)).filter((f) => f.eventId === mvId);
    check("the owner is shown who to tell, and both times", flag?.flag === "moved" && flag.contactName === "Dana Example" && flag.from.getTime() === at(d(16), "09:00").getTime() && flag.to?.getTime() === at(d(17), "11:00").getTime());
    const told = await alerts(a);
    check("and the team gets a text, never the customer", told.length === 1 && /moved in Google Calendar from .* They haven't been told/.test(String(told[0].payload.reason)) &&
      !(await db.query.jobs.findFirst({ where: and(eq(jobs.tenantId, a.tenant.id), eq(jobs.type, "appointment_reminder")) })));
    check("the CRM hears appointment.rescheduled", (await db.query.jobs.findMany({ where: and(eq(jobs.tenantId, a.tenant.id), eq(jobs.type, "webhook_delivery")) }))
      .some((j) => (j.payload.event as { type?: string }).type === "appointment.rescheduled"));
    check("it is in the morning summary", /1 booking|\d bookings/.test((await buildDigest(a.tenant.id))!.text) && /haven't been told/.test((await buildDigest(a.tenant.id))!.text));
    await sync(a); await sync(a);
    check("later syncs change and say nothing more", (await alerts(a)).length === 1 && startOf(mail, mv.appointment_id) === at(d(17), "11:00").getTime());
    mail.edit(mvId, timed(d(18), "09:00", "10:00")); await sync(a);
    check("moved again: still from the time the customer knows", (await calendarFlags(a.tenant.id)).find((f) => f.eventId === mvId)?.from.getTime() === at(d(16), "09:00").getTime());
    await resolveCalendarFlag(a.tenant.id, mvId);
    const reminders = await db.query.jobs.findMany({ where: and(eq(jobs.tenantId, a.tenant.id), eq(jobs.type, "appointment_reminder")) });
    check("once the owner says they've told them, reminders are set for the new time", reminders.length > 0 && reminders.every((j) => j.payload.startsAt === at(d(18), "09:00").toISOString()) &&
      !(await calendarFlags(a.tenant.id)).some((f) => f.eventId === mvId));
    mail.edit(mvId, timed(d(19), "09:00", "10:00")); await sync(a);
    mail.edit(mvId, timed(d(18), "09:00", "10:00")); await sync(a);
    check("moved and put back: nothing left to tell", (await appt(mv.appointment_id)).startsAt.getTime() === at(d(18), "09:00").getTime() && !(await calendarFlags(a.tenant.id)).some((f) => f.eventId === mvId));
    mail.edit(mvId, timed(d(14), "10:00", "11:00")); await sync(a);
    check("dropped on top of another booking: the owner's choice stands, and the overlap is pointed out",
      (await appt(mv.appointment_id)).startsAt.getTime() === at(d(14), "10:00").getTime() && (await calendarFlags(a.tenant.id)).find((f) => f.eventId === mvId)?.overlaps === true);
    await db.update(tenants).set({ settings: sql`coalesce(${tenants.settings}, '{}'::jsonb) || '{"bookingsAtOnce": 2}'::jsonb` }).where(eq(tenants.id, a.tenant.id));
    mail.edit(mvId, timed(d(14), "10:30", "11:30")); await sync(a);
    check("… but where two fit at once, that is no overlap", (await calendarFlags(a.tenant.id)).find((f) => f.eventId === mvId)?.overlaps === false);
    await db.update(tenants).set({ settings: sql`${tenants.settings} - 'bookingsAtOnce'` }).where(eq(tenants.id, a.tenant.id));
    await db.update(appointments).set({ status: "pending", rescheduleRequestedAt: new Date() }).where(eq(appointments.id, String(mv.appointment_id)));
    await sync(a); mail.edit(mvId, timed(d(20), "09:00", "10:00")); await sync(a);
    const answered = await appt(mv.appointment_id);
    check("moving one the customer asked to change settles their request", answered.status === "confirmed" && answered.rescheduleRequestedAt === null);

    mail.edit(mvId, { start: { date: d(20) }, end: { date: d(21) } }); await sync(a);
    check("made all-day: there is no time to move to, so the booking stays and the owner is told", (await appt(mv.appointment_id)).startsAt.getTime() === at(d(20), "09:00").getTime() &&
      (await calendarFlags(a.tenant.id)).find((f) => f.eventId === mvId)?.flag === "all_day");

    await db.delete(jobs).where(eq(jobs.tenantId, a.tenant.id));
    mail.edit(eventIdFor(String(good.appointment_id)), { status: "cancelled" }); await sync(a);
    check("deleted in Google: cancelled here, slot open, owner told", (await appt(good.appointment_id)).status === "cancelled" && (await a.open(d(14))).includes("10:00") &&
      (await calendarFlags(a.tenant.id)).find((f) => f.eventId === eventIdFor(String(good.appointment_id)))?.flag === "deleted" && (await alerts(a)).some((j) => /deleted in Google Calendar/.test(String(j.payload.reason))));
    check("and it isn't put back", (await sync(a)) && ours(mail, good.appointment_id)!.status === "cancelled");
    mail.edit(eventIdFor(String(bad.appointment_id)), { repeats: [{ dateTime: at(d(14), "09:00").toISOString() }] }); await sync(a);
    check("made repeating, so its own entry vanishes from the list: not mistaken for deleted", (await appt(bad.appointment_id)).status === "confirmed");

    const same = await a.book(d(21), "09:00"); await syncCalendar(a.tenant.id);
    const sameId = eventIdFor(String(same.appointment_id));
    await db.update(appointments).set({ status: "pending" }).where(eq(appointments.id, String(same.appointment_id)));
    google.beforeWrite = () => { google.beforeWrite = null; mail.edit(sameId, timed(d(21), "12:00", "13:00")); };
    await sync(a);
    check("the owner moving it in the same second as our update isn't overwritten", startOf(mail, same.appointment_id) === at(d(21), "12:00").getTime());
    await sync(a);
    check("and wins on the next pass", (await appt(same.appointment_id)).startsAt.getTime() === at(d(21), "12:00").getTime());

    /* ── */ console.log("\nTokens that expire, and access that is taken away");
    await db.update(calendarConnections).set({ accessExpiresAt: new Date(Date.now() - 1000) }).where(eq(calendarConnections.tenantId, a.tenant.id));
    const stale = await asked(async () => { await a.book(d(22), "09:00"); });
    check("an expired token isn't refreshed while a caller waits", stale.length === 0);
    const fresh = await asked(() => syncCalendar(a.tenant.id));
    check("the sync refreshes it", fresh.filter((r) => r.path === "/token" && r.form.get("grant_type") === "refresh_token").length === 1 && (await row(a)).accessExpiresAt!.getTime() > Date.now() + 3000_000);
    mail.accessTokens.clear();
    await sync(a);
    check("a token refused early is refreshed once and the sync carries on", (await row(a)).status === "connected" && (await row(a)).failures === 0);
    mail.accessTokens.clear(); mail.refreshTokens.clear();
    await sync(a);
    const cut = await calendarStatus(a.tenant.id);
    check("access removed in Google: the owner sees reconnect", cut.state === "reconnect" && cut.name === "owner@shop.example");
    check("and in the morning summary", /needs reconnecting/.test((await buildDigest(a.tenant.id))!.text));
    const cutCalls = await asked(async () => {
      check("bookings carry on, on the last known busy times", (await a.book(d(22), "11:00")).ok === true && (await a.open(d(8))) === "");
      await sync(a); await syncDueCalendars(a.tenant.id);
    });
    check("and Google isn't asked again until then", cutCalls.length === 0);
    check("reconnecting picks up where it left off", (await connect(google, a, mail)) === "connected" && (await sync(a)) && (await calendarStatus(a.tenant.id)).state === "connected" &&
      mail.live().some((e) => e.start.dateTime && new Date(e.start.dateTime).getTime() === at(d(22), "11:00").getTime()));
    const key = process.env.TOKEN_ENCRYPTION_KEY; process.env.TOKEN_ENCRYPTION_KEY = "another-key-entirely-0123456789abcdef";
    await sync(a);
    check("a changed encryption key asks for a reconnect instead of failing for ever", (await calendarStatus(a.tenant.id)).state === "reconnect");
    process.env.TOKEN_ENCRYPTION_KEY = key;

    const other = google.account("second@shop.example");
    const active = (await db.select({ n: sql<number>`count(*)::int` }).from(appointments).where(and(eq(appointments.tenantId, a.tenant.id), sql`status in ('confirmed','pending')`)))[0].n;
    await connect(google, a, other); await sync(a);
    const stillActive = (await db.select({ n: sql<number>`count(*)::int` }).from(appointments).where(and(eq(appointments.tenantId, a.tenant.id), sql`status in ('confirmed','pending')`)))[0].n;
    check("connecting a different account adds the bookings there, and cancels none", stillActive === active && other.live().length === active, `${active} → ${stillActive}, ${other.live().length} events`);
    await connect(google, a, mail); await sync(a);

    /* ── */ console.log("\nOne business never sees another's");
    const theirs = google.account("owner@other.example");
    theirs.add(timed(d(3), "11:00", "13:00"));
    await connect(google, b, theirs);
    const bBook = await b.book(d(23), "09:00");
    const both = await asked(async () => { await sync(a); await sync(b); });
    check("each calendar is read with its own token only", both.filter((r) => r.token).every((r) => mail.accessTokens.has(r.token!) || theirs.accessTokens.has(r.token!)) &&
      Boolean(ours(theirs, bBook.appointment_id)) && !ours(mail, bBook.appointment_id) && theirs.live().length === 2);
    check("their busy times stay apart", (await b.open(d(3))) === "09:00 09:30 10:00" && (await a.open(d(3))) === "10:30 11:00 11:30 12:00" && (await b.open(d(8))) === ALL, [await b.open(d(3)), await a.open(d(3))]);
    const aFlag = (await calendarFlags(a.tenant.id))[0];
    check("one can't clear or see the other's notices", Boolean(aFlag) && (await resolveCalendarFlag(b.tenant.id, aFlag.eventId)) === false && (await calendarFlags(a.tenant.id)).some((f) => f.eventId === aFlag.eventId) &&
      (await calendarFlags(b.tenant.id)).length === 0);
    theirs.add({ ...timed(d(24), "09:00", "10:00"), id: mvId });
    await sync(b);
    check("an event carrying the other's booking id is just a busy hour", (await b.open(d(24))).startsWith("10:00") && (await appt(mv.appointment_id)).tenantId === a.tenant.id);
    google.fault = null;

    /* ── */ console.log("\nTwo callers, one slot");
    const callers = await Promise.all(Array.from({ length: 5 }, (_, i) => a.customer(`Caller ${i}`, `+1617555071${i}`)));
    google.delayMs = 200;
    const rush = await Promise.all(callers.map((c) => a.book(d(25), "09:00", c)));
    google.delayMs = 0;
    check("five at once: one is booked, four are told it's taken", rush.filter((r) => r.ok).length === 1 && rush.filter((r) => r.error === TAKEN).length === 4);
    google.fault = () => "hang";
    const waiting = a.book(d(26), "09:00", callers[0]);
    await new Promise((r) => setTimeout(r, 250));
    const held = (await db.execute(sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())`)) as unknown as { n: number }[];
    check("while one booking waits on Google, nothing is locked", held[0].n === 0 && (await waiting).ok === true, held);
    google.fault = null;

    /* ── */ console.log("\nErasing a customer");
    const ann = await a.customer("Ann Erased", "+16175550755");
    const annBook = await a.book(d(27), "09:00", ann); await sync(a);
    check("their booking is in the calendar", ours(mail, annBook.appointment_id)?.status === "confirmed");
    await eraseContact(a.tenant.id, ann.contactId, "test"); await sync(a);
    check("erased here, then removed from Google too", ours(mail, annBook.appointment_id)?.status === "cancelled" && !(await link(annBook.appointment_id)));

    /* ── */ console.log("\nThe worker");
    // Only its calendar timer: the whole worker would run whatever else is queued in this database.
    const stop = keepCalendarsSynced(2000, a.tenant.id); // the worker's own pace
    const w0 = Date.now();
    const quick = await a.book(d(28), "09:00");
    while (!(await link(quick.appointment_id))?.pushed && Date.now() - w0 < 10_000) await new Promise((r) => setTimeout(r, 50));
    const took = Date.now() - w0;
    stop();
    check("a booking is in Google within ten seconds", Boolean(ours(mail, quick.appointment_id)) && took < 10_000, `${took}ms`);

    /* ── */ console.log("\nDisconnecting");
    const before = mail.live().length;
    const off = await disconnectCalendar(a.tenant.id);
    check("access is handed back and every token is gone", off.left === null && mail.refreshTokens.size === 0 && !(await row(a)) && (await calendarStatus(a.tenant.id)).state === "disconnected");
    check("the owner's calendar is left as it was, and its busy times no longer block", mail.live().length === before && (await a.open(d(8))) === ALL);
    google.fault = (r) => (r.path === "/revoke" ? { status: 500, reason: "backendError" } : null);
    check("if Google can't be told, it is still gone here and the owner is told where to remove it", (await disconnectCalendar(b.tenant.id)).left === "google" && !(await row(b)));
    google.fault = null;
    await connect(google, a, mail); await sync(a);
    check("connecting again later doesn't add anything twice", mail.live().length === before, `${before} → ${mail.live().length}`);

    /* ── */ console.log("\nSecrets");
    const tokens = google.seen.flatMap((r) => [r.token, r.form.get("refresh_token"), r.form.get("code"), r.form.get("token"), r.form.get("code_verifier")]).filter((t): t is string => Boolean(t));
    const everything = logged.join("\n");
    check("no token, code or secret was ever logged", logged.length > 0 && tokens.length > 20 && !tokens.some((t) => everything.includes(t)) && !everything.includes(CLIENT.secret) && !everything.includes("quotes the request"));
    const stored = JSON.stringify([await db.query.events.findMany({ where: eq(events.tenantId, a.tenant.id) }), await db.query.jobs.findMany({ where: eq(jobs.tenantId, a.tenant.id) }), await db.query.calendarConnections.findMany()]);
    check("or stored readable", !tokens.some((t) => stored.includes(t)));
    check("nothing tried to reach the internet", strayRequests === 0);
  } finally {
    pointAtTestServer(null);
    google.stop();
    await db.delete(tenants).where(like(tenants.slug, `${base}%`));
  }

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

/** The next time this Sunday comes round: the nth of the month, or the last with -1. */
function nextSunday(month: number, nth: number): string {
  for (let year = new Date().getUTCFullYear(); ; year++) {
    const days = Array.from({ length: 31 }, (_, i) => new Date(Date.UTC(year, month - 1, i + 1))).filter((x) => x.getUTCMonth() === month - 1 && x.getUTCDay() === 0);
    const date = days.at(nth > 0 ? nth - 1 : nth)!;
    if (date.getTime() > Date.now() + 30 * 86400_000) return date.toISOString().slice(0, 10);
  }
}

/** Run as if it were `ms` from now, for dates past the 120 days a sync looks ahead. */
async function shiftClock(ms: number, work: () => Promise<void>): Promise<void> {
  const Real = Date;
  class Shifted extends Real {
    constructor(...a: unknown[]) { super(...((a.length ? a : [Real.now() + ms]) as [number])); }
    static now() { return Real.now() + ms; }
  }
  globalThis.Date = Shifted as DateConstructor;
  try { await work(); } finally { globalThis.Date = Real; }
}

/** A real process, really killed, the moment Google has added the event. */
async function killedMidAdd(google: MockGoogle, tenantId: string): Promise<void> {
  const added = new Promise<void>((resolve) => {
    google.fault = (r) => {
      if (r.method !== "POST") return null;
      setTimeout(resolve, 30);
      return "stuck";
    };
  });
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/calendar-sync-test.ts", "--sync", google.origin, tenantId], { stdio: "ignore", env: process.env });
  await added;
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  google.fault = null;
}

if (process.argv[2] === "--sync") {
  setUp();
  pointAtTestServer(process.argv[3]);
  void syncCalendar(process.argv[4]).then(() => process.exit(0));
} else {
  main().catch((err) => {
    console.log(err);
    process.exit(1);
  });
}
