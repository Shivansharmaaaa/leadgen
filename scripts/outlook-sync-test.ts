import { addDays } from "date-fns";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { asc, inArray, and, eq, like } from "drizzle-orm";
import { appointments, calendarConnections, calendarLinks, contacts, conversations, db, locations, tenants } from "@/server/db";
import { executeTool } from "@/server/agent/tools";
import { buildDigest } from "@/server/features/digest";
import { eraseContact } from "@/server/features/erasure";
import { eventIdFor } from "@/server/integrations/calendar-busy";
import { calendarFlags, calendarStatus, disconnectCalendar, finishConnect, startConnect, syncCalendar } from "@/server/integrations/calendar-sync";
import { pointAtTestServer } from "@/server/integrations/google";
import { outlookConfig, pointAtTestOutlook } from "@/server/integrations/outlook";
import { MockGoogle } from "./mock-google";
import { MockOutlook, type Mailbox } from "./mock-outlook";
import { testSlug } from "./test-tenant";

/**
 * Outlook calendar sync against a mock Microsoft on 127.0.0.1: what differs
 * from Google. The passes, flags and retries they share are in
 * calendar-sync-test.
 *
 *   npm run outlook-sync:test
 */
process.env.LLM_PROVIDER = "scripted";
delete process.env.TWILIO_ACCOUNT_SID;
const CLIENT = { id: "ms-client", secret: "ms-secret" };
const KEYS = ["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "TOKEN_ENCRYPTION_KEY"];
const realFetch = globalThis.fetch;
let stray = 0;
globalThis.fetch = (input, init) => {
  if (new URL(input instanceof Request ? input.url : String(input)).hostname !== "127.0.0.1") { stray++; return Promise.reject(new Error("refused")); }
  return realFetch(input, init);
};
const logged: string[] = [];
for (const k of ["error", "warn"] as const) console[k] = (...a: unknown[]) => { logged.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(" ")); };
let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail !== "" && !ok ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (!ok) failures++;
}
const TZ = "America/New_York", H = 3600_000;
const d = (n: number) => formatInTimeZone(addDays(new Date(), n), TZ, "yyyy-MM-dd");
const at = (date: string, hhmm: string) => fromZonedTime(`${date}T${hhmm}:00`, TZ);

async function shop(slug: string) {
  const [tenant] = await db.insert(tenants).values({ name: "Test Plumbing", slug, country: "US", timezone: TZ }).returning();
  const [location] = await db.insert(locations).values({ tenantId: tenant.id, name: "Main", timezone: TZ, hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: "09:00", close: "13:00" })) }).returning();
  const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: "Dana Example", primaryPhone: "+16175550701" }).returning();
  const [convo] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel: "sms" }).returning();
  const ctx = { tenant, location, contactId: contact.id, conversationId: convo.id };
  return {
    tenant, contactId: contact.id,
    open: async (date: string) => ((await executeTool(ctx, "check_availability", { service: "Repair", from_date: date, days: 1, duration_minutes: 60 }) as { slots?: { starts_at: string }[] }).slots ?? []).map((s) => s.starts_at.slice(11, 16)).join(" "),
    book: async (date: string, hhmm: string) => {
      const r = await executeTool(ctx, "book_appointment", { service: "Repair", starts_at: formatInTimeZone(at(date, hhmm), TZ, "yyyy-MM-dd'T'HH:mm:ssXXX"), duration_minutes: 60 }) as { ok: boolean; appointment_id?: string; error?: string };
      return { ok: r.ok, id: String(r.appointment_id), error: r.error };
    },
  };
}
type Shop = Awaited<ReturnType<typeof shop>>;
const ALL = "09:00 09:30 10:00 10:30 11:00 11:30 12:00";
const row = async (s: Shop) => (await db.query.calendarConnections.findFirst({ where: eq(calendarConnections.tenantId, s.tenant.id) }))!;
const appt = async (id: string) => (await db.query.appointments.findFirst({ where: eq(appointments.id, id) }))!;
const link = async (id: string) => db.query.calendarLinks.findFirst({ where: eq(calendarLinks.eventId, eventIdFor(id)) });
async function sync(s: Shop) {
  await db.update(calendarConnections).set({ nextSyncAt: new Date(0), failures: 0 }).where(eq(calendarConnections.tenantId, s.tenant.id));
  return syncCalendar(s.tenant.id);
}
const keyed = (b: Mailbox, id: string) => b.live().filter((e) => e.singleValueExtendedProperties?.some((p) => p.value === eventIdFor(id)));
const startOf = (b: Mailbox, id: string) => new Date(`${keyed(b, id)[0]?.start.dateTime.slice(0, 19)}Z`).getTime();

async function main() {
  const base = await testSlug("outlook-sync-test");
  await db.delete(tenants).where(like(tenants.slug, `${base}%`));
  const ms = await new MockOutlook(CLIENT).start(), google = await new MockGoogle({ id: "g", secret: "gs" }).start();
  const asked = async (work: () => Promise<unknown>) => { const n = ms.seen.length; await work(); return ms.seen.slice(n); };
  const connect = async (s: Shop, box: Mailbox, scope?: string) => {
    const { url, cookie } = startConnect("outlook", s.tenant.id)!;
    return finishConnect("outlook", { tenantId: s.tenant.id, cookie, state: new URL(url).searchParams.get("state"), code: ms.consent(url, box, scope), error: null });
  };
  try {
    console.log("\nSetting up");
    for (const k of KEYS) delete process.env[k];
    process.env.APP_URL = "http://localhost:3100";
    const a = await shop(`${base}-a`), b = await shop(`${base}-b`);
    check("nothing set up: nothing to connect", (await calendarStatus(a.tenant.id)).state === "not_set_up" && startConnect("outlook", a.tenant.id) === null);
    Object.assign(process.env, { MICROSOFT_CLIENT_ID: CLIENT.id, MICROSOFT_CLIENT_SECRET: CLIENT.secret, TOKEN_ENCRYPTION_KEY: "only-for-this-test-0123456789abcdef" });
    check("Outlook works without Google", (await calendarStatus(a.tenant.id)).available.join() === "outlook" && startConnect("google", a.tenant.id) === null);
    Object.assign(process.env, { GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "gs" });
    check("or both are offered", (await calendarStatus(a.tenant.id)).available.join() === "google,outlook");
    const no = (f: () => void) => { try { f(); return false; } catch { return true; } };
    const env = process.env as Record<string, string | undefined>;
    check("only this machine can stand in for Microsoft, and not in production", no(() => pointAtTestOutlook("https://evil.example")) && (() => { env.NODE_ENV = "production"; const r = no(() => pointAtTestOutlook(ms.origin)); delete env.NODE_ENV; return r; })());
    check("until then the owner goes to Microsoft", new URL(startConnect("outlook", a.tenant.id)!.url).origin === "https://login.microsoftonline.com");
    pointAtTestOutlook(ms.origin); pointAtTestServer(google.origin);

    console.log("\nConnecting");
    const box = ms.mailbox("owner@shop.example"), early = await a.book(d(2), "09:00");
    const s1 = startConnect("outlook", a.tenant.id)!, q = new URL(s1.url).searchParams;
    check("asks for the calendar and nothing else, with PKCE", q.get("scope") === "offline_access https://graph.microsoft.com/Calendars.ReadWrite" && q.get("code_challenge_method") === "S256" && q.get("redirect_uri") === "http://localhost:3100/settings/outlook/callback");
    const back = (p: "google" | "outlook", o = {}) => finishConnect(p, { tenantId: a.tenant.id, cookie: s1.cookie, state: q.get("state"), code: "x", error: null, ...o });
    const none = await asked(async () => {
      check("an answer for another business, or for Google, is refused", (await back("outlook", { tenantId: b.tenant.id })) === "expired" && (await back("google")) === "expired" && (await back("outlook", { state: "z" })) === "expired");
      check("saying no connects nothing", (await back("outlook", { code: null, error: "access_denied" })) === "declined" && !(await row(a)));
    });
    check("and Microsoft wasn't asked", none.length === 0);
    check("without the calendar permission it isn't connected", (await connect(a, box, "openid")) === "not_ticked" && !(await row(a)));
    check("an account with no Outlook calendar is said", (await connect(a, ms.mailbox("x@y.example", false))) === "no_calendar" && !(await row(a)));
    check("connected", (await connect(a, box)) === "connected");
    const saved = JSON.stringify(await row(a));
    check("tokens are encrypted", ![...box.access, ...box.refresh].some((t) => saved.includes(t)));
    await sync(a);
    const st = await calendarStatus(a.tenant.id);
    check("settings show which calendar", st.state === "connected" && st.label === "Outlook Calendar" && st.name === "owner@shop.example" && st.lastSyncedAt !== null, st);
    check("an earlier booking is in it, as busy, with who and how to reach them", keyed(box, early.id).length === 1 && startOf(box, early.id) === at(d(2), "09:00").getTime() && keyed(box, early.id)[0].showAs === "busy" &&
      keyed(box, early.id)[0].subject === "Repair — Dana Example" && keyed(box, early.id)[0].body!.content.includes("+16175550701"), keyed(box, early.id));

    console.log("\nBusy times");
    box.add(at(d(3), "09:00"), at(d(3), "10:00"));
    box.add(at(d(3), "10:00"), at(d(3), "13:00"), { showAs: "free" });
    box.add(at(d(3), "10:00"), at(d(3), "13:00"), { showAs: "workingElsewhere" });
    box.add(at(d(3), "10:00"), at(d(3), "13:00"), { responseStatus: { response: "declined" } });
    box.add(at(d(3), "10:00"), at(d(3), "13:00"), { isCancelled: true });
    box.add(at(d(4), "09:00"), at(d(4), "10:00"), { showAs: "tentative" }); box.add(at(d(4), "12:00"), at(d(4), "13:00"), { showAs: "oof" });
    const reads = await asked(() => sync(a));
    check("busy blocks; free, working elsewhere, declined and cancelled don't", (await a.open(d(3))) === "10:00 10:30 11:00 11:30 12:00", await a.open(d(3)));
    check("tentative and out of office block", (await a.open(d(4))) === "10:00 10:30 11:00", await a.open(d(4)));
    check("titles, text and guests are never asked for", reads.every((r) => r.method !== "GET" || (r.query.has("$select") && !/subject|body|attendees|location/.test(r.query.get("$select")!))) && !JSON.stringify(await row(a)).includes("Private"));
    for (const [how, shift] of [["as midnight UTC", 0], ["shifted from New York", 5 * H], ["shifted from London in summer", -H]] as const) {
      const from = new Date(`${d(6)}T00:00:00Z`).getTime() + shift;
      const e = box.add(new Date(from), new Date(from + 24 * H), { isAllDay: true }); await sync(a);
      check(`an all-day event sent ${how} blocks that day only`, (await a.open(d(5))) === ALL && (await a.open(d(6))) === "" && (await a.open(d(7))) === ALL, [await a.open(d(5)), await a.open(d(6)), await a.open(d(7))]);
      box.edit(e.id, { where: "deleted" });
    }
    ms.pageSize = 2; await sync(a); ms.pageSize = 1000;
    check("every page is read", (await a.open(d(3))) === "10:00 10:30 11:00 11:30 12:00" && (await a.open(d(4))) === "10:00 10:30 11:00");
    ms.pageSize = 2; ms.nextAt = "https://evil.example/steal"; await sync(a); ms.pageSize = 1000; ms.nextAt = null;
    check("a next page anywhere else isn't followed, and the last busy times stay", stray === 0 && (await row(a)).lastError === "strange_link" && (await a.open(d(3))).startsWith("10:00"));
    const odd = box.add(at(d(3), "11:00"), at(d(3), "12:00")); box.edit(odd.id, { start: { dateTime: "2027-01-01T09:00:00", timeZone: "Pacific Standard Time" } }); await sync(a);
    check("a time in a zone we didn't ask for isn't guessed at", (await row(a)).lastError === "unreadable"); box.edit(odd.id, { where: "deleted" }); await sync(a);
    box.add(at(d(8), "09:00"), at(d(8), "10:00"));
    const late = await a.book(d(8), "09:00");
    check("asked again at the moment of booking", !late.ok && /just taken/.test(late.error ?? ""), late);

    console.log("\nBookings");
    const one = await a.book(d(9), "09:00"); await sync(a);
    check("added once, and its id kept", keyed(box, one.id).length === 1 && (await link(one.id))?.remoteId === keyed(box, one.id)[0].id);
    const idle = await asked(() => sync(a));
    check("a quiet minute is one request", idle.length === 1, idle.map((r) => r.path));
    check("our own event isn't busy time", !(await row(a)).busy.some(([s]) => s === at(d(9), "09:00").getTime()));
    for (const dup of ["409", "first"] as const) {
      ms.duplicates = dup;
      const day = dup === "409" ? d(10) : d(11), lost = await a.book(day, "09:00");
      ms.fault = (r) => (r.method === "POST" && r.path.endsWith("/events") ? "lost" : null); await sync(a); ms.fault = null;
      check(`the add worked but its answer was lost (${dup})`, keyed(box, lost.id).length === 1 && !(await link(lost.id))?.remoteId);
      await sync(a); await sync(a);
      check("the next try finds it instead of adding another", keyed(box, lost.id).length === 1 && Boolean((await link(lost.id))?.pushed));
    }
    const gone = await a.book(d(12), "09:00");
    ms.fault = (r) => (r.method === "POST" && r.path.endsWith("/events") ? "lost" : null); await sync(a); ms.fault = null;
    await db.update(appointments).set({ status: "cancelled" }).where(eq(appointments.id, gone.id)); await sync(a);
    check("cancelled before we learned its id: still removed", keyed(box, gone.id).length === 0);
    await db.update(appointments).set({ startsAt: at(d(9), "11:00"), endsAt: at(d(9), "12:00"), status: "pending" }).where(eq(appointments.id, one.id));
    box.edit(keyed(box, one.id)[0].id, { subject: "Bring the ladder" }); await sync(a);
    check("moved here: moved there, as tentative, and the owner's title stays", startOf(box, one.id) === at(d(9), "11:00").getTime() && keyed(box, one.id)[0].showAs === "tentative" && keyed(box, one.id)[0].subject === "Bring the ladder");

    console.log("\nWhat the owner does in Outlook");
    box.move(keyed(box, one.id)[0].id, at(d(13), "10:00"), at(d(13), "11:00")); await sync(a);
    const flag = (await calendarFlags(a.tenant.id)).find((f) => f.eventId === eventIdFor(one.id));
    check("moved: the booking follows, and the owner is asked to tell the customer", (await appt(one.id)).startsAt.getTime() === at(d(13), "10:00").getTime() && flag?.flag === "moved");
    check("the morning summary says Outlook", /changed or clashed in your Outlook Calendar/.test((await buildDigest(a.tenant.id))!.text));
    for (const answers of [false, true]) {
      ms.deletedAnswer = answers;
      const x = await a.book(answers ? d(15) : d(14), "09:00"); await sync(a);
      box.edit(keyed(box, x.id)[0].id, { where: "deleted" }); await sync(a);
      check(`deleted${answers ? ", though its id still answers from Deleted Items" : ""}: cancelled and flagged`, (await appt(x.id)).status === "cancelled" && (await calendarFlags(a.tenant.id)).some((f) => f.eventId === eventIdFor(x.id) && f.flag === "deleted"));
      await sync(a); check("and not added back", keyed(box, x.id).length === 0);
    }
    ms.deletedAnswer = false;
    const far = await a.book(d(16), "09:00"); await sync(a);
    box.move(keyed(box, far.id)[0].id, at(d(200), "09:00"), at(d(200), "10:00")); await sync(a);
    check("moved past what we list: followed, not taken for deleted", (await appt(far.id)).startsAt.getTime() === at(d(200), "09:00").getTime(), await appt(far.id));
    const rep = await a.book(d(17), "09:00"); await sync(a); box.edit(keyed(box, rep.id)[0].id, { type: "seriesMaster" }); await sync(a);
    check("made to repeat: still booked", (await appt(rep.id)).status === "confirmed");
    const ad = await a.book(d(18), "09:00"); await sync(a);
    const mid = new Date(`${d(18)}T00:00:00Z`); box.move(keyed(box, ad.id)[0].id, mid, new Date(mid.getTime() + 24 * H)); box.edit(keyed(box, ad.id)[0].id, { isAllDay: true }); await sync(a);
    check("made all-day: the booking keeps its time", (await appt(ad.id)).startsAt.getTime() === at(d(18), "09:00").getTime() && (await calendarFlags(a.tenant.id)).some((f) => f.eventId === eventIdFor(ad.id) && f.flag === "all_day"));
    const race = await a.book(d(19), "09:00"); await sync(a);
    await db.update(appointments).set({ startsAt: at(d(19), "11:00"), endsAt: at(d(19), "12:00") }).where(eq(appointments.id, race.id));
    ms.beforeWrite = () => { ms.beforeWrite = null; box.move(keyed(box, race.id)[0].id, at(d(19), "10:00"), at(d(19), "11:00")); }; await sync(a); await sync(a);
    check("both moved it in the same second: the owner's time wins", (await appt(race.id)).startsAt.getTime() === at(d(19), "10:00").getTime() && startOf(box, race.id) === at(d(19), "10:00").getTime());

    console.log("\nAccess");
    const old = [...box.refresh]; box.access.clear(); await sync(a);
    check("each refresh token is swapped for the next", (await row(a)).failures === 0 && old.length >= 1 && box.access.size === 1);
    box.access.clear(); await sync(a);
    check("and the new one works", (await row(a)).status === "connected" && (await row(a)).failures === 0);
    ms.fault = () => ({ status: 429, code: "TooManyRequests" }); await sync(a); ms.fault = null;
    check("told to slow down: waits, and stays connected", (await row(a)).status === "connected" && (await row(a)).failures === 1 && (await calendarStatus(a.tenant.id)).problem!.startsWith("Microsoft isn't answering"));
    await sync(a); process.env.MICROSOFT_CLIENT_SECRET = "expired"; box.access.clear(); await sync(a);
    check("our own secret ran out: said, and nobody has to reconnect", (await row(a)).status === "connected" && /registration/.test((await calendarStatus(a.tenant.id)).problem ?? ""), await calendarStatus(a.tenant.id));
    process.env.MICROSOFT_CLIENT_SECRET = CLIENT.secret; await sync(a);
    box.access.clear(); box.refresh.clear(); await sync(a);
    check("access taken away: the owner is asked to reconnect", (await calendarStatus(a.tenant.id)).state === "reconnect" && /Your Outlook Calendar needs reconnecting/.test((await buildDigest(a.tenant.id))!.text));
    const before = box.live().length;
    check("reconnecting the same account adds nothing twice", (await connect(a, box)) === "connected" && (await sync(a)) && box.live().length === before);

    console.log("\nAnother calendar");
    const live = async () => (await db.query.appointments.findMany({ where: and(eq(appointments.tenantId, a.tenant.id), eq(appointments.status, "confirmed")) })).map((x) => x.id);
    const held = await live(), box2 = ms.mailbox("new@shop.example");
    await connect(a, box2); await sync(a);
    check("a different account: every booking is added there, and none is taken for deleted", held.length > 3 && (await live()).length === held.length && held.every((id) => keyed(box2, id).length === 1), [held.length, (await live()).length]);
    const g = google.account("owner@gmail.example"), gs = startConnect("google", a.tenant.id)!;
    await finishConnect("google", { tenantId: a.tenant.id, cookie: gs.cookie, state: new URL(gs.url).searchParams.get("state"), code: google.consent(gs.url, g), error: null });
    await sync(a); await sync(a);
    check("switching to Google does the same", (await live()).length === held.length && g.live().length >= held.length && (await calendarStatus(a.tenant.id)).label === "Google Calendar", [g.live().length, held.length]);
    await connect(a, box2); await sync(a); await sync(a);
    check("and back to Outlook finds them again", (await live()).length === held.length && held.every((id) => keyed(box2, id).length === 1));

    const off = await disconnectCalendar(a.tenant.id);
    check("disconnecting forgets it, leaves the events, and says where else to remove us", off.left === "outlook" && !(await row(a)) && held.every((id) => keyed(box2, id).length === 1));
    // The nearest one and the furthest: a booking months ahead isn't in the list a first look asks for.
    const byStart = await db.query.appointments.findMany({ where: inArray(appointments.id, held), orderBy: asc(appointments.startsAt) });
    const dropped = [byStart[0].id, byStart.at(-1)!.id];
    await db.update(appointments).set({ status: "cancelled" }).where(inArray(appointments.id, dropped));
    await connect(b, box2); await sync(b);
    check("another business on that calendar leaves them alone, and counts them as busy", held.every((id) => keyed(box2, id).length === 1) && (await db.query.calendarLinks.findMany({ where: eq(calendarLinks.tenantId, b.tenant.id) })).length === 0 && (await row(b)).busy.length > 0);
    await connect(a, box2); await sync(a);
    check("connected again: those cancelled meanwhile are removed, however far ahead, and the rest aren't doubled", held.every((id) => keyed(box2, id).length === (dropped.includes(id) ? 0 : 1)), held.map((id) => keyed(box2, id).length));
    await eraseContact(a.tenant.id, a.contactId, "test"); await sync(a);
    check("erasing the customer removes their events", held.every((id) => keyed(box2, id).length === 0), held.filter((id) => keyed(box2, id).length).length);

    console.log("\nKept private");
    const secrets = [...box.access, ...box.refresh, ...box2.access, ...box2.refresh, CLIENT.secret, "secret-detail", "quotes the request"];
    check("no token or Microsoft text in any log", logged.length > 0 && !logged.some((l) => secrets.some((x) => l.includes(x))), logged.slice(0, 3));
    check("nothing tried to leave this machine", stray === 0);
    check("ready when asked", outlookConfig() !== null);
  } finally {
    pointAtTestOutlook(null); pointAtTestServer(null); ms.stop(); google.stop();
    await db.delete(tenants).where(like(tenants.slug, `${base}%`));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.log(e, logged.slice(-3)); process.exit(1); });
