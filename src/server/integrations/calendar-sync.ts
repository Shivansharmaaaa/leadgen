import { whoIsComing } from "@/server/features/booked-for";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { addDays } from "date-fns";
import { formatInTimeZone } from "date-fns-tz";
import {
  db, appointments, calendarConnections, calendarLinks, contacts, conversations, events, jobs, locations, tenants,
  type BusinessHours, type Db,
} from "@/server/db";
import { atOnce, busiest } from "@/server/agent/tools";
import { lockBookings } from "@/server/core/booking-lock";
import { scheduleAppointmentReminders } from "@/server/features/reminders";
import { isOpen, nextOpening } from "@/server/features/staff-alerts";
import { contactData, publish } from "@/server/features/webhooks";
import { appointmentIdFrom, eventIdFor } from "./calendar-busy";
import {
  beginConnect, CalendarError, checkState, connectCookieOptions, timeKey, type CalendarEvent, type CalendarProvider, type EventTimes, type OAuthConfig, type ProviderId,
} from "./calendar-provider";
import { google } from "./google";
import { outlook } from "./outlook";
import { seal, unseal } from "./secrets";

/**
 * Two-way sync with the owner's Google or Outlook calendar.
 *
 * Nothing queues "send this booking". Each pass compares what every upcoming
 * booking is with what was last written there and fixes the difference, so
 * a crash, a missed nudge or a day of the calendar being down all heal the same way:
 * the next pass finishes the job. Retries can't duplicate because an event's id
 * is made from the booking's; Outlook makes up its own, so there ours travels on
 * the event and is looked for first.
 *
 * If the owner moves or deletes one of our events, the calendar wins (master prompt,
 * Part 6): the appointment follows. The customer still has the old time in
 * their head, so the owner is told at once, and the customer hears nothing from
 * us until the owner says they've been told.
 */

const HORIZON_DAYS = 120;
const EVERY_MS = 60_000;
/** Longer than a pass may run, so only a crashed worker's hold runs out. */
const HOLD_MS = 180_000;
const PASS_MS = 120_000;
const REQUEST_MS = 10_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const AT_ONCE = 3;

type Connection = typeof calendarConnections.$inferSelect;
type Appointment = typeof appointments.$inferSelect;
type Link = typeof calendarLinks.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Flag = "moved" | "deleted" | "all_day" | "clash";

const LIVE: Appointment["status"][] = ["confirmed", "pending"];

/* ── Connecting ────────────────────────────────────────────────────────── */

const PROVIDERS: Record<ProviderId, CalendarProvider> = { google, outlook };
export const providerOf = (c: { provider: string }): CalendarProvider => PROVIDERS[c.provider as ProviderId] ?? google;
const ready = () => Object.values(PROVIDERS).filter((p) => p.config());

export function startConnect(id: ProviderId, tenantId: string) {
  const cfg = PROVIDERS[id].config();
  return cfg && { ...beginConnect(PROVIDERS[id], cfg, tenantId), cookieOptions: connectCookieOptions(id, cfg) };
}

export type ConnectResult = "connected" | "not_set_up" | "expired" | "declined" | "not_ticked" | "no_calendar" | "failed";

/** The owner is back from Google or Microsoft. */
export async function finishConnect(id: ProviderId, a: {
  tenantId: string; cookie: string | undefined; state: string | null; code: string | null; error: string | null;
}): Promise<ConnectResult> {
  const p = PROVIDERS[id], cfg = p.config();
  if (!cfg) return "not_set_up";
  // First, so nothing in a forged link is acted on.
  const verifier = checkState(id, a.cookie, a.state, a.tenantId);
  if (!verifier) return "expired";
  if (a.error || !a.code) return a.error === "access_denied" ? "declined" : "failed";

  try {
    const t = await p.exchangeCode(cfg, a.code, verifier);
    // Google lets people untick a permission and still continue.
    if (!p.granted(t) || !t.refreshToken) {
      await p.revokeToken?.(t.refreshToken ?? t.accessToken);
      return t.refreshToken ? "not_ticked" : "failed";
    }
    let account: { id: string; name: string | null } | undefined;
    try {
      account = await p.ownIds?.account(t.accessToken, REQUEST_MS);
    } catch (err) {
      // A Microsoft account without an Outlook mailbox behind it.
      if (err instanceof CalendarError && err.kind === "rejected") return "no_calendar";
      throw err;
    }
    const values = {
      provider: id, accountId: account?.id ?? null, ...(account ? { calendarName: account.name } : {}), status: "connected", refreshToken: seal(t.refreshToken, a.tenantId), accessToken: seal(t.accessToken, a.tenantId),
      accessExpiresAt: t.expiresAt, failures: 0, lastError: null, nextSyncAt: new Date(),
    };
    await db.transaction(async (tx) => {
      const before = (await tx.select().from(calendarConnections).where(eq(calendarConnections.tenantId, a.tenantId)).for("update"))[0];
      // Another calendar: nothing we knew about the last one holds here. Google
      // notices by itself when its account changes, because our ids aren't there.
      const other = before && (before.provider !== id || before.accountId !== values.accountId);
      await tx.insert(calendarConnections).values({ tenantId: a.tenantId, ...values }).onConflictDoUpdate({
        target: calendarConnections.tenantId, set: { ...values, ...(other ? { busy: [], lastSyncedAt: null, connectedAt: new Date(), lockedUntil: null } : {}) },
      });
      if (other) {
        await tx.update(calendarLinks).set({ remoteId: null, pushed: null, googleTime: null })
          .where(and(eq(calendarLinks.tenantId, a.tenantId), or(isNull(calendarLinks.pushed), ne(calendarLinks.pushed, "cancelled"))));
      }
    });
    return "connected";
  } catch (err) {
    console.error(`connecting ${p.name} failed:`, codeOf(err));
    return "failed";
  }
}

/** Forgets the calendar. Events already in it are the owner's, and stay. */
/** `left`: where the owner still has to take our access away. */
export async function disconnectCalendar(tenantId: string): Promise<{ left: ProviderId | null }> {
  const [gone] = await db.delete(calendarConnections).where(eq(calendarConnections.tenantId, tenantId)).returning();
  if (!gone) return { left: null };
  const token = unseal(gone.refreshToken, tenantId);
  const p = providerOf(gone);
  return { left: token && (await p.revokeToken?.(token)) ? null : p.id };
}

export type CalendarStatus = {
  state: "not_set_up" | "disconnected" | "connected" | "reconnect";
  /** The one connected, or "your calendar" for none. */
  provider: ProviderId | null;
  label: string;
  /** What can be connected on this server. */
  available: ProviderId[];
  name: string | null;
  lastSyncedAt: Date | null;
  problem: string | null;
};

/** For the owner's pages. Built field by field so a token can't come along. */
export async function calendarStatus(tenantId: string): Promise<CalendarStatus> {
  const c = await db.query.calendarConnections.findFirst({
    columns: { provider: true, status: true, calendarName: true, lastSyncedAt: true, lastError: true, failures: true, connectedAt: true },
    where: eq(calendarConnections.tenantId, tenantId),
  });
  const p = c ? providerOf(c) : null, company = p?.company ?? "";
  const available = ready().map((x) => x.id);
  const shown = { provider: p?.id ?? null, label: p?.name ?? "calendar", available, name: c?.calendarName ?? null, lastSyncedAt: c?.lastSyncedAt ?? null };
  if (p ? !p.config() : !available.length) return { state: "not_set_up", ...shown, problem: null };
  if (!c) return { state: "disconnected", ...shown, problem: null };
  if (c.status !== "connected") return { state: "reconnect", ...shown, problem: null };
  const quietFor = Date.now() - (c.lastSyncedAt ?? c.connectedAt).getTime();
  return {
    state: "connected", ...shown,
    problem: c.lastError === "booking_refused" ? `${company} refused one of your bookings, so it may be missing from your calendar.`
      : c.failures > 0 && /accessNotConfigured|SERVICE_DISABLED|client/i.test(c.lastError ?? "") ? `${company} is refusing this app. Whoever runs this server needs to fix its ${company} registration.`
      : c.failures > 0 ? `${company} isn't answering. Bookings carry on, and your calendar catches up by itself.`
      : quietFor > 10 * 60_000 ? "Nothing has synced for over ten minutes. Is the background worker running?" : null,
  };
}

/* ── When to sync ──────────────────────────────────────────────────────── */

/** Take one connection that is due, so no two workers sync it at once. */
async function claim(tenantId?: string): Promise<Connection | undefined> {
  const now = new Date();
  const c = calendarConnections;
  const due = db.select({ id: c.id }).from(c).where(and(
    inArray(c.provider, ready().map((p) => p.id)), eq(c.status, "connected"), lte(c.nextSyncAt, now), or(isNull(c.lockedUntil), lt(c.lockedUntil, now)),
    tenantId ? eq(c.tenantId, tenantId) : undefined,
  )).orderBy(asc(c.nextSyncAt)).limit(1).for("update", { skipLocked: true });
  // The next time is set now, not at the end: a booking made during the pass
  // pulls it forward again, and finishing must not undo that.
  const [row] = await db.update(c)
    .set({ lockedUntil: new Date(now.getTime() + HOLD_MS), nextSyncAt: new Date(now.getTime() + EVERY_MS) })
    .where(inArray(c.id, due)).returning();
  return row;
}

let active = 0;

/**
 * Every calendar that is due. The worker calls this every couple of seconds,
 * also while earlier calls are still busy, so one slow calendar takes up one
 * place and the others carry on. Tests pass their own tenant, so a developer's
 * connected calendar is never touched.
 */
export async function syncDueCalendars(tenantId?: string): Promise<number> {
  if (!ready().length) return 0;
  const one = async () => {
    let n = 0;
    for (let c = await claim(tenantId); c; c = await claim(tenantId)) { await syncConnection(c); n++; }
    return n;
  };
  const started: Promise<number>[] = [];
  for (; active < AT_ONCE; active++) started.push(one().finally(() => { active--; }));
  return (await Promise.all(started)).reduce((a, b) => a + b, 0);
}

/** One business's calendar, if it is due. Never throws: how it went is on the connection. */
export async function syncCalendar(tenantId: string): Promise<boolean> {
  const c = ready().length ? await claim(tenantId) : undefined;
  if (c) await syncConnection(c);
  return Boolean(c);
}

async function syncConnection(c: Connection): Promise<void> {
  const c$ = calendarConnections;
  try {
    const { refused, finished } = await pass(c, providerOf(c));
    await db.update(c$).set({
      failures: 0, lastError: refused ? "booking_refused" : null, lockedUntil: null, ...(finished ? {} : { nextSyncAt: new Date() }),
    }).where(and(eq(c$.id, c.id), eq(c$.lockedUntil, c.lockedUntil!)));
  } catch (err) {
    const code = codeOf(err);
    console.error(`calendar sync failed for tenant ${c.tenantId}: ${code}`);
    if (err instanceof CalendarError && err.kind === "revoked") {
      // Not if the owner has connected again while this pass was failing.
      await db.update(c$).set({ status: "reconnect", lastError: code, lockedUntil: null })
        .where(and(eq(c$.id, c.id), eq(c$.refreshToken, c.refreshToken)));
      return;
    }
    const now = new Date();
    const wait = new Date(now.getTime() + Math.min(MAX_BACKOFF_MS, EVERY_MS * 2 ** Math.min(c.failures, 10)));
    await db.update(c$).set({
      failures: c.failures + 1, lastError: code, lockedUntil: null,
      nextSyncAt: sql`case when ${c$.nextSyncAt} > ${now.toISOString()}::timestamptz then ${wait.toISOString()}::timestamptz else ${c$.nextSyncAt} end`,
    }).where(and(eq(c$.id, c.id), eq(c$.lockedUntil, c.lockedUntil!)));
  }
}

/** Safe to log and store. A database error's message is ours; anything from the calendar is already only a code. */
function codeOf(err: unknown): string {
  if (err instanceof CalendarError) return err.code;
  console.error(err instanceof Error ? err.message : "unknown error");
  return "internal";
}

/* ── One pass ──────────────────────────────────────────────────────────── */

type Ask = <T>(request: (token: string) => Promise<T>) => Promise<T>;

/** Runs a request with a working access token, refreshing it ahead of time so live checks never have to. */
async function signedIn(c: Connection, p: CalendarProvider, cfg: OAuthConfig): Promise<Ask> {
  const refreshToken = unseal(c.refreshToken, c.tenantId);
  // Sealed with a key this deployment no longer has.
  if (!refreshToken) throw new CalendarError("revoked", 0, "unreadable_token");
  let token = c.accessToken && c.accessExpiresAt && c.accessExpiresAt.getTime() > Date.now() + 5 * 60_000
    ? unseal(c.accessToken, c.tenantId) : null;

  const refresh = async () => {
    const t = await p.refreshTokens(cfg, refreshToken, REQUEST_MS);
    const kept = t.refreshToken ? seal(t.refreshToken, c.tenantId) : c.refreshToken;
    await db.update(calendarConnections)
      .set({ accessToken: seal(t.accessToken, c.tenantId), accessExpiresAt: t.expiresAt, refreshToken: kept })
      .where(and(eq(calendarConnections.id, c.id), eq(calendarConnections.refreshToken, c.refreshToken)));
    c.refreshToken = kept;
    return t.accessToken;
  };

  token ??= await refresh();
  return async (request) => {
    try {
      return await request(token!);
    } catch (err) {
      if (!(err instanceof CalendarError) || err.kind !== "auth") throw err;
      token = await refresh();
      try {
        return await request(token);
      } catch (again) {
        throw again instanceof CalendarError && again.kind === "auth" ? new CalendarError("revoked", again.status, again.code) : again;
      }
    }
  };
}

/** The calendar, spoken to by our own keys whatever it calls the events itself. */
type Calendar = {
  p: CalendarProvider;
  list(from: Date, to: Date): Promise<{ name: string | null; events: CalendarEvent[] }>;
  get(key: string): Promise<CalendarEvent | null>;
  insert(key: string, e: EventTimes & { summary: string; description: string }): Promise<"added" | "exists">;
  move(key: string, etag: string | null, t: EventTimes): Promise<"moved" | "missing" | "changed">;
  remove(key: string): Promise<void>;
};

async function openCalendar(c: Connection, p: CalendarProvider, tz: string): Promise<Calendar> {
  const ask = await signedIn(c, p, p.config()!);
  const own = p.ownIds;
  const ids = new Map(own ? (await db.query.calendarLinks.findMany({
    columns: { eventId: true, remoteId: true }, where: and(eq(calendarLinks.tenantId, c.tenantId), isNotNull(calendarLinks.remoteId)),
  })).map((l) => [l.eventId, l.remoteId!]) : []);
  /** Null when it isn't there. Looked for, because an add whose answer was lost may still have worked. */
  const idOf = async (key: string): Promise<string | null> => {
    if (!own) return key;
    const id = ids.get(key) ?? await ask((t) => own.find(t, key, REQUEST_MS));
    if (id) ids.set(key, id);
    return id;
  };
  return {
    p,
    async list(from, to) {
      const got = await ask((t) => p.listEvents(t, from, to, tz, 3 * REQUEST_MS));
      // The first look since connecting: our events from an earlier connection are still in there.
      if (own && !c.lastSyncedAt) {
        const there = new Set(got.events.map((e) => e.id));
        for (const [id, key] of await ask((t) => own.keysOf(t, there, REQUEST_MS))) {
          const appointmentId = appointmentIdFrom(key);
          // Another business may share this calendar: its bookings stay its own.
          const mine = appointmentId && await db.query.appointments.findFirst({
            columns: { id: true }, where: and(eq(appointments.id, appointmentId), eq(appointments.tenantId, c.tenantId)),
          });
          if (!mine) continue;
          await db.insert(calendarLinks).values({ eventId: key, tenantId: c.tenantId, connectionId: c.id, appointmentId, remoteId: id })
            .onConflictDoUpdate({ target: calendarLinks.eventId, set: { remoteId: id }, setWhere: eq(calendarLinks.tenantId, c.tenantId) });
          ids.set(key, id);
        }
      }
      const keys = new Map([...ids].map(([key, id]) => [id, key]));
      return { name: got.name, events: got.events.map((e) => ({ ...e, id: keys.get(e.id) ?? e.id })) };
    },
    async get(key) {
      const id = await idOf(key);
      const e = id ? await ask((t) => p.getEvent(t, id, tz, REQUEST_MS)) : null;
      return e && { ...e, id: key };
    },
    async insert(key, e) {
      const { result, id } = await ask((t) => p.insertEvent(t, key, e, String(c.connectedAt.getTime()), REQUEST_MS));
      if (own) {
        ids.set(key, id);
        await db.update(calendarLinks).set({ remoteId: id }).where(eq(calendarLinks.eventId, key));
      }
      return result;
    },
    async move(key, etag, times) {
      const id = await idOf(key);
      return id ? ask((t) => p.moveEvent(t, id, etag, times, REQUEST_MS)) : "missing";
    },
    async remove(key) {
      const id = await idOf(key);
      if (id) await ask((t) => p.deleteEvent(t, id, REQUEST_MS));
    },
  };
}

async function pass(c: Connection, p: CalendarProvider): Promise<{ refused: number; finished: boolean }> {
  const stopAt = Date.now() + PASS_MS;
  const [tenant, location] = await Promise.all([
    db.query.tenants.findFirst({ where: eq(tenants.id, c.tenantId) }),
    db.query.locations.findFirst({ where: eq(locations.tenantId, c.tenantId) }),
  ]);
  if (!tenant) return { refused: 0, finished: true };
  const biz = { tz: location?.timezone ?? tenant.timezone, hours: location?.hours ?? [], tenant, label: p.name };
  const calendar = await openCalendar(c, p, biz.tz);

  /* 1. What the calendar says. */
  const now = new Date();
  const until = addDays(now, HORIZON_DAYS);
  const { name, events: listed } = await calendar.list(addDays(now, -1), until);
  const inCalendar = new Map(listed.map((e) => [e.id, e]));
  const ours = new Set([
    ...(await db.select({ id: appointments.id }).from(appointments)
      .where(and(eq(appointments.tenantId, c.tenantId), gt(appointments.endsAt, addDays(now, -2))))).map((a) => eventIdFor(a.id)),
    ...(await db.select({ id: calendarLinks.eventId }).from(calendarLinks).where(eq(calendarLinks.tenantId, c.tenantId))).map((l) => l.id),
  ]);
  // Cancelled while nothing was connected, and too far ahead to have been listed: noted
  // here, or its event would stay. Removing one that isn't there does no harm.
  if (!c.lastSyncedAt) {
    const unseen = await db.select({ id: appointments.id }).from(appointments)
      .where(and(eq(appointments.tenantId, c.tenantId), eq(appointments.status, "cancelled"), gte(appointments.startsAt, until)));
    if (unseen.length) {
      await db.insert(calendarLinks).values(unseen.map((a) => ({ eventId: eventIdFor(a.id), tenantId: c.tenantId, connectionId: c.id, appointmentId: a.id })))
        .onConflictDoNothing();
    }
  }
  const busy = merge(listed.filter((e) => e.blocks && !ours.has(e.id)).map((e) => [e.start.getTime(), e.end.getTime()]));
  await db.update(calendarConnections).set({ busy, ...(name ? { calendarName: name } : {}), lastSyncedAt: new Date() }).where(eq(calendarConnections.id, c.id));

  /* 2. What the owner changed there. */
  const upcoming = async () => {
    const [rows, links] = await Promise.all([
      db.query.appointments.findMany({
        where: and(eq(appointments.tenantId, c.tenantId), gt(appointments.endsAt, now)), orderBy: asc(appointments.startsAt),
      }),
      db.query.calendarLinks.findMany({ where: eq(calendarLinks.tenantId, c.tenantId) }),
    ]);
    const byId = new Map(links.map((l) => [l.eventId, l]));
    return { rows, byId, orphans: links.filter((l) => !l.appointmentId) };
  };
  const before = await upcoming();
  for (const a of before.rows) {
    const link = before.byId.get(eventIdFor(a.id));
    // Only an event we know reached this calendar can have been changed in it.
    if (!LIVE.includes(a.status) || !link?.pushed || link.pushed === "cancelled") continue;
    let e = inCalendar.get(link.eventId) ?? null;
    if (!e) {
      if (link.googleTime && new Date(link.googleTime.split("/")[0]) >= until) continue; // too far ahead to have been listed
      // Missing from the list isn't proof: it may be past the horizon now, or repeating. Ask.
      e = await calendar.get(link.eventId);
      if (e) inCalendar.set(e.id, e);
    }
    if (!e) {
      // Never in this calendar: the owner connected a different account. Add it there, below.
      await db.update(calendarLinks).set({ pushed: null, googleTime: null }).where(eq(calendarLinks.eventId, link.eventId));
    } else if (e.cancelled || (e.time !== link.googleTime && e.time !== timeKey(a.startsAt, a.endsAt))) {
      await ownerChanged(biz, a, link, e);
    } else if (e.time !== link.googleTime) {
      await db.update(calendarLinks).set({ googleTime: e.time }).where(eq(calendarLinks.eventId, link.eventId));
    }
  }

  /* 3. What we have that the calendar doesn't. */
  const after = await upcoming();
  let refused = 0;
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (err) {
      // One booking the calendar won't take must not hold up the rest.
      if (err instanceof CalendarError && err.kind !== "rejected") throw err;
      console.error(`calendar: one booking not synced for tenant ${c.tenantId}: ${codeOf(err)}`);
      refused++;
    }
  };
  for (const l of after.orphans) {
    if (Date.now() > stopAt) return { refused, finished: false };
    await attempt(async () => {
      await calendar.remove(l.eventId);
      await db.delete(calendarLinks).where(eq(calendarLinks.eventId, l.eventId));
    });
  }
  // Cancellations first: they free time in the calendar.
  const rows = [...after.rows].sort((x, y) => Number(y.status === "cancelled") - Number(x.status === "cancelled"));
  for (const a of rows) {
    if (Date.now() > stopAt) return { refused, finished: false };
    const link = after.byId.get(eventIdFor(a.id));
    if (a.status === "cancelled") {
      if (link ? link.pushed !== "cancelled" : inCalendar.has(eventIdFor(a.id))) {
        await attempt(async () => {
          await calendar.remove(eventIdFor(a.id));
          if (link) await db.update(calendarLinks).set({ pushed: "cancelled" }).where(eq(calendarLinks.eventId, link.eventId));
        });
      }
    } else if (LIVE.includes(a.status) && link?.pushed !== "cancelled" && link?.pushed !== pushKey(a)) {
      await attempt(() => push(calendar, c, biz, a, link, inCalendar.get(eventIdFor(a.id)) ?? null, busy));
    }
  }
  return { refused, finished: true };
}

const pushKey = (a: Appointment) => `${timeKey(a.startsAt, a.endsAt)}/${a.status}`;
/** A customer who asked to move still holds the slot, shown as tentative. */
const timesOf = (a: Appointment): EventTimes => ({ start: a.startsAt, end: a.endsAt, tentative: a.status === "pending" });

type Biz = { tz: string; hours: BusinessHours[]; tenant: typeof tenants.$inferSelect; /** "Google Calendar" */ label: string };

async function push(
  calendar: Calendar, c: Connection, biz: Biz, a: Appointment, link: Link | undefined, e: CalendarEvent | null, busy: [number, number][],
): Promise<void> {
  const eventId = eventIdFor(a.id);
  if (!link) {
    // Booked while the calendar couldn't be asked, or the owner added something the
    // same moment. Older bookings are left alone: they may well be in there by hand.
    const clash = a.createdAt > c.connectedAt && busy.some(([s, end]) => s < a.endsAt.getTime() && end > a.startsAt.getTime());
    // Written before the event, so an event never exists that we have no record of.
    await db.transaction(async (tx) => {
      const [added] = await tx.insert(calendarLinks).values({
        eventId, tenantId: c.tenantId, connectionId: c.id, appointmentId: a.id,
        ...(clash ? { flag: "clash" satisfies Flag, flaggedAt: new Date() } : {}),
      }).onConflictDoNothing().returning();
      if (added && clash) await tellTeam(tx, biz, a, "clash", `the ${a.service} booked for ${say(a.startsAt, biz.tz)} clashes with something in your ${biz.label}`);
    });
  }

  let result: "added" | "exists" | "moved" | "missing" | "changed" = "exists";
  if (!link?.pushed) {
    const contact = await db.query.contacts.findFirst({ where: eq(contacts.id, a.contactId) });
    result = await calendar.insert(eventId, {
      ...timesOf(a),
      summary: `${a.service} — ${whoIsComing(a.notes, contact?.displayName ?? contact?.primaryPhone ?? "Customer")}`,
      description: [
        contact?.primaryPhone ? `Phone: ${contact.primaryPhone}` : null, a.notes ? `Notes: ${a.notes}` : null,
        "Booked by your assistant. Move or delete it here and the booking follows; you'll be reminded to tell the customer.",
      ].filter(Boolean).join("\n"),
    });
  }
  if (result === "exists") {
    const there = e ?? await calendar.get(eventId);
    // With its etag, so a change the owner makes this very second isn't overwritten.
    result = await calendar.move(eventId, there?.etag ?? null, timesOf(a));
    // Deleted in the last second. In Outlook it is gone for good, so the next pass has to see that, not add it again.
    if (result === "missing" && calendar.p.ownIds && link?.pushed) return;
  }
  if (result === "changed") return; // the next pass sees what the owner did
  await db.update(calendarLinks)
    .set(result === "missing" ? { pushed: null, googleTime: null } : { pushed: pushKey(a), googleTime: timeKey(a.startsAt, a.endsAt) })
    .where(eq(calendarLinks.eventId, eventId));
}

/* ── The owner moved or deleted a booking there ───────────────────────── */

const say = (d: Date, tz: string) => formatInTimeZone(d, tz, "EEE d MMM 'at' h:mm a");

async function ownerChanged(biz: Biz, a: Appointment, link: Link, e: CalendarEvent): Promise<void> {
  const from = link.flag === "moved" && link.flagDetail?.from ? link.flagDetail.from : a.startsAt.toISOString();
  const was = say(new Date(from), biz.tz);
  // An all-day event has no time to move the customer to, so the booking stays put.
  const kind: Flag = e.cancelled ? "deleted" : e.allDay ? "all_day" : "moved";
  const movedBack = kind === "moved" && e.start.toISOString() === from;

  // All or nothing: a booking must never change without the owner being told.
  const applied = await db.transaction(async (tx) => {
    await lockBookings(tx, a.tenantId);
    let overlaps = false;
    if (kind !== "all_day") {
      const changed = await tx.update(appointments)
        .set(kind === "deleted" ? { status: "cancelled" } : {
          startsAt: e.start, endsAt: e.end,
          // If they had asked to move it, this is the new time.
          status: "confirmed", rescheduleRequestedAt: null, customerConfirmedAt: null,
        })
        // Only the booking we compared: one changed since is looked at again next pass.
        .where(and(eq(appointments.id, a.id), eq(appointments.tenantId, a.tenantId), eq(appointments.status, a.status),
          sql`date_trunc('milliseconds', ${appointments.startsAt}) = ${a.startsAt.toISOString()}::timestamptz`))
        .returning({ id: appointments.id });
      if (!changed.length) return false;
      const others = kind === "moved" ? await tx.query.appointments.findMany({
        columns: { startsAt: true, endsAt: true },
        where: and(eq(appointments.tenantId, a.tenantId), ne(appointments.id, a.id), inArray(appointments.status, LIVE),
          lt(appointments.startsAt, e.end), gt(appointments.endsAt, e.start)),
      }) : [];
      overlaps = busiest(others.map((o) => ({ start: o.startsAt, end: o.endsAt })), e.start, e.end) >= atOnce(biz);
    }
    await tx.update(calendarLinks).set({
      googleTime: e.time, ...(kind === "deleted" ? { pushed: "cancelled" } : {}),
      ...(movedBack ? { flag: null, flagDetail: null, flaggedAt: null } : {
        flag: kind, flaggedAt: new Date(), flagDetail: { from, ...(kind === "moved" ? { to: e.start.toISOString(), overlaps } : {}) },
      }),
    }).where(eq(calendarLinks.eventId, link.eventId));
    await tx.insert(events).values({
      tenantId: a.tenantId, contactId: a.contactId,
      type: kind === "deleted" ? "appointment_cancelled" : kind === "moved" ? "appointment_moved" : "appointment_calendar_change",
      payload: { appointmentId: a.id, by: `owner via ${biz.label}`, from: a.startsAt.toISOString(), ...(kind === "moved" ? { to: e.start.toISOString() } : {}) },
    });
    if (!movedBack) {
      await tellTeam(tx, biz, a, `${kind}:${e.time}`, kind === "deleted"
        ? `their ${a.service} on ${was} was deleted in ${biz.label}, so it is cancelled. They haven't been told`
        : kind === "all_day" ? `their ${a.service} on ${was} was made an all-day event in ${biz.label}. The booking keeps its time`
        : `their ${a.service} was moved in ${biz.label} from ${was} to ${say(e.start, biz.tz)}. They haven't been told` +
          (overlaps ? ", and it overlaps another booking" : ""));
    }
    return true;
  });
  if (!applied || kind === "all_day") return;
  await publish(a.tenantId, kind === "deleted" ? "appointment.cancelled" : "appointment.rescheduled", {
    appointment_id: a.id, service: a.service, starts_at: (kind === "deleted" ? a.startsAt : e.start).toISOString(),
    ...(kind === "moved" ? { ends_at: e.end.toISOString(), previous_starts_at: a.startsAt.toISOString() } : {}),
    contact: await contactData(a.contactId),
  });
}

/**
 * A text to the team about this customer, through the same alert they get for a
 * handover. Queued with the change itself, and held until opening time.
 */
async function tellTeam(tx: Tx, biz: Biz, a: Appointment, key: string, reason: string): Promise<void> {
  const convo = await tx.query.conversations.findFirst({
    where: and(eq(conversations.tenantId, a.tenantId), eq(conversations.contactId, a.contactId)), orderBy: desc(conversations.lastMessageAt),
  });
  if (!convo) return; // still on the dashboard and in the morning summary
  const now = new Date();
  await tx.insert(jobs).values({
    tenantId: a.tenantId, type: "staff_alert", payload: { conversationId: convo.id, reason, urgency: "soon" },
    runAt: isOpen(now, biz.hours, biz.tz) ? now : nextOpening(now, biz.hours, biz.tz) ?? now,
    idempotencyKey: `calendar_alert:${a.id}:${key}`,
  }).onConflictDoNothing();
}

/* ── What the owner still has to do ────────────────────────────────────── */

export type CalendarFlag = {
  eventId: string; flag: Flag; service: string; contactName: string | null; phone: string | null;
  from: Date; to: Date | null; overlaps: boolean;
};

export async function calendarFlags(tenantId: string): Promise<CalendarFlag[]> {
  const rows = await db.select({ l: calendarLinks, a: appointments, name: contacts.displayName, phone: contacts.primaryPhone })
    .from(calendarLinks)
    .innerJoin(appointments, eq(appointments.id, calendarLinks.appointmentId))
    .innerJoin(contacts, eq(contacts.id, appointments.contactId))
    .where(and(eq(calendarLinks.tenantId, tenantId), isNotNull(calendarLinks.flag)))
    .orderBy(asc(appointments.startsAt));
  return rows.map(({ l, a, name, phone }) => ({
    eventId: l.eventId, flag: l.flag as Flag, service: a.service, contactName: name, phone,
    from: new Date(l.flagDetail?.from ?? a.startsAt), to: l.flagDetail?.to ? new Date(l.flagDetail.to) : null, overlaps: Boolean(l.flagDetail?.overlaps),
  }));
}

/** The owner has told the customer. Only now do reminders for the new time make sense. */
export async function resolveCalendarFlag(tenantId: string, eventId: string): Promise<boolean> {
  const link = await db.query.calendarLinks.findFirst({
    where: and(eq(calendarLinks.eventId, eventId), eq(calendarLinks.tenantId, tenantId), isNotNull(calendarLinks.flag)),
  });
  if (!link) return false;
  await db.update(calendarLinks).set({ flag: null, flagDetail: null, flaggedAt: null }).where(eq(calendarLinks.eventId, link.eventId));
  if (link.flag === "moved" && link.appointmentId) await scheduleAppointmentReminders(link.appointmentId);
  return true;
}

function merge(list: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [s, e] of [...list].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}
