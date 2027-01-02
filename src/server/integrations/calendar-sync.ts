import { whoIsComing } from "@/server/features/booked-for";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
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
import { eventIdFor } from "./calendar-busy";
import {
  beginConnect, checkState, deleteEvent, exchangeCode, getEvent, googleConfig, GoogleError, insertEvent, listEvents, moveEvent,
  refreshTokens, revokeToken, SCOPE, timeKey, type CalendarEvent, type EventTimes, type GoogleConfig,
} from "./google";
import { seal, unseal } from "./secrets";

/**
 * Two-way sync with the owner's Google Calendar.
 *
 * Nothing queues "send this booking". Each pass compares what every upcoming
 * booking is with what was last written to Google and fixes the difference, so
 * a crash, a missed nudge or a day of Google being down all heal the same way:
 * the next pass finishes the job. Retries can't duplicate because an event's id
 * is made from the booking's.
 *
 * If the owner moves or deletes one of our events, Google wins (master prompt,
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

export function startGoogleConnect(tenantId: string): { url: string; cookie: string } | null {
  const cfg = googleConfig();
  return cfg && beginConnect(cfg, tenantId);
}

export type ConnectResult = "connected" | "not_set_up" | "expired" | "declined" | "not_ticked" | "failed";

/** The owner is back from Google. */
export async function finishGoogleConnect(a: {
  tenantId: string; cookie: string | undefined; state: string | null; code: string | null; error: string | null;
}): Promise<ConnectResult> {
  const cfg = googleConfig();
  if (!cfg) return "not_set_up";
  // First, so nothing in a forged link is acted on.
  const verifier = checkState(a.cookie, a.state, a.tenantId);
  if (!verifier) return "expired";
  if (a.error || !a.code) return a.error === "access_denied" ? "declined" : "failed";

  try {
    const t = await exchangeCode(cfg, a.code, verifier);
    // Google lets people untick a permission and still continue.
    if (!t.scopes.includes(SCOPE) || !t.refreshToken) {
      await revokeToken(t.refreshToken ?? t.accessToken);
      return t.refreshToken ? "not_ticked" : "failed";
    }
    const values = {
      status: "connected", refreshToken: seal(t.refreshToken, a.tenantId), accessToken: seal(t.accessToken, a.tenantId),
      accessExpiresAt: t.expiresAt, failures: 0, lastError: null, nextSyncAt: new Date(),
    };
    await db.insert(calendarConnections).values({ tenantId: a.tenantId, ...values })
      .onConflictDoUpdate({ target: calendarConnections.tenantId, set: values });
    return "connected";
  } catch (err) {
    console.error("connecting Google Calendar failed:", codeOf(err));
    return "failed";
  }
}

/** Forgets the calendar. Events already in it are the owner's, and stay. */
export async function disconnectGoogle(tenantId: string): Promise<{ revoked: boolean }> {
  const [gone] = await db.delete(calendarConnections).where(eq(calendarConnections.tenantId, tenantId)).returning();
  if (!gone) return { revoked: true };
  const token = unseal(gone.refreshToken, tenantId);
  return { revoked: token ? await revokeToken(token) : false };
}

export type CalendarStatus = {
  state: "not_set_up" | "disconnected" | "connected" | "reconnect";
  name: string | null;
  lastSyncedAt: Date | null;
  problem: string | null;
};

/** For the owner's pages. Built field by field so a token can't come along. */
export async function calendarStatus(tenantId: string): Promise<CalendarStatus> {
  const c = await db.query.calendarConnections.findFirst({
    columns: { status: true, calendarName: true, lastSyncedAt: true, lastError: true, failures: true, connectedAt: true },
    where: eq(calendarConnections.tenantId, tenantId),
  });
  const shown = { name: c?.calendarName ?? null, lastSyncedAt: c?.lastSyncedAt ?? null };
  if (!googleConfig()) return { state: "not_set_up", ...shown, problem: null };
  if (!c) return { state: "disconnected", ...shown, problem: null };
  if (c.status !== "connected") return { state: "reconnect", ...shown, problem: null };
  const quietFor = Date.now() - (c.lastSyncedAt ?? c.connectedAt).getTime();
  return {
    state: "connected", ...shown,
    problem: c.lastError === "booking_refused" ? "Google refused one of your bookings, so it may be missing from your calendar."
      : c.failures > 0 && /accessNotConfigured|SERVICE_DISABLED|client/i.test(c.lastError ?? "") ? "Google is refusing this app. Its Google Cloud project needs fixing."
      : c.failures > 0 ? "Google isn't answering. Bookings carry on, and your calendar catches up by itself."
      : quietFor > 10 * 60_000 ? "Nothing has synced for over ten minutes. Is the background worker running?" : null,
  };
}

/* ── When to sync ──────────────────────────────────────────────────────── */

/** Take one connection that is due, so no two workers sync it at once. */
async function claim(tenantId?: string): Promise<Connection | undefined> {
  const now = new Date();
  const c = calendarConnections;
  const due = db.select({ id: c.id }).from(c).where(and(
    eq(c.status, "connected"), lte(c.nextSyncAt, now), or(isNull(c.lockedUntil), lt(c.lockedUntil, now)),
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
  if (!googleConfig()) return 0;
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
  const c = googleConfig() ? await claim(tenantId) : undefined;
  if (c) await syncConnection(c);
  return Boolean(c);
}

async function syncConnection(c: Connection): Promise<void> {
  const c$ = calendarConnections;
  try {
    const { refused, finished } = await pass(c, googleConfig()!);
    await db.update(c$).set({
      failures: 0, lastError: refused ? "booking_refused" : null, lockedUntil: null, ...(finished ? {} : { nextSyncAt: new Date() }),
    }).where(and(eq(c$.id, c.id), eq(c$.lockedUntil, c.lockedUntil!)));
  } catch (err) {
    const code = codeOf(err);
    console.error(`calendar sync failed for tenant ${c.tenantId}: ${code}`);
    if (err instanceof GoogleError && err.kind === "revoked") {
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

/** Safe to log and store. A database error's message is ours; anything from Google is already only a code. */
function codeOf(err: unknown): string {
  if (err instanceof GoogleError) return err.code;
  console.error(err instanceof Error ? err.message : "unknown error");
  return "internal";
}

/* ── One pass ──────────────────────────────────────────────────────────── */

type Google = <T>(request: (token: string) => Promise<T>) => Promise<T>;

/** Runs a request with a working access token, refreshing it ahead of time so live checks never have to. */
async function signedIn(c: Connection, cfg: GoogleConfig): Promise<Google> {
  const refreshToken = unseal(c.refreshToken, c.tenantId);
  // Sealed with a key this deployment no longer has.
  if (!refreshToken) throw new GoogleError("revoked", 0, "unreadable_token");
  let token = c.accessToken && c.accessExpiresAt && c.accessExpiresAt.getTime() > Date.now() + 5 * 60_000
    ? unseal(c.accessToken, c.tenantId) : null;

  const refresh = async () => {
    const t = await refreshTokens(cfg, refreshToken, REQUEST_MS);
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
      if (!(err instanceof GoogleError) || err.kind !== "auth") throw err;
      token = await refresh();
      try {
        return await request(token);
      } catch (again) {
        throw again instanceof GoogleError && again.kind === "auth" ? new GoogleError("revoked", again.status, again.code) : again;
      }
    }
  };
}

async function pass(c: Connection, cfg: GoogleConfig): Promise<{ refused: number; finished: boolean }> {
  const stopAt = Date.now() + PASS_MS;
  const google = await signedIn(c, cfg);
  const [tenant, location] = await Promise.all([
    db.query.tenants.findFirst({ where: eq(tenants.id, c.tenantId) }),
    db.query.locations.findFirst({ where: eq(locations.tenantId, c.tenantId) }),
  ]);
  if (!tenant) return { refused: 0, finished: true };
  const biz = { tz: location?.timezone ?? tenant.timezone, hours: location?.hours ?? [], tenant };

  /* 1. What the calendar says. */
  const now = new Date();
  const until = addDays(now, HORIZON_DAYS);
  const { name, events: listed } = await google((t) => listEvents(t, addDays(now, -1), until, biz.tz, 3 * REQUEST_MS));
  const inGoogle = new Map(listed.map((e) => [e.id, e]));
  const ours = new Set([
    ...(await db.select({ id: appointments.id }).from(appointments)
      .where(and(eq(appointments.tenantId, c.tenantId), gt(appointments.endsAt, addDays(now, -2))))).map((a) => eventIdFor(a.id)),
    ...(await db.select({ id: calendarLinks.eventId }).from(calendarLinks).where(eq(calendarLinks.tenantId, c.tenantId))).map((l) => l.id),
  ]);
  const busy = merge(listed.filter((e) => e.blocks && !ours.has(e.id)).map((e) => [e.start.getTime(), e.end.getTime()]));
  await db.update(calendarConnections).set({ busy, calendarName: name, lastSyncedAt: new Date() }).where(eq(calendarConnections.id, c.id));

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
    let e = inGoogle.get(link.eventId) ?? null;
    if (!e) {
      if (link.googleTime && new Date(link.googleTime.split("/")[0]) >= until) continue; // too far ahead to have been listed
      // Missing from the list isn't proof: it may be past the horizon now, or repeating. Ask.
      e = await google((t) => getEvent(t, link.eventId, biz.tz, REQUEST_MS));
      if (e) inGoogle.set(e.id, e);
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
      // One booking Google won't take must not hold up the rest.
      if (err instanceof GoogleError && err.kind !== "rejected") throw err;
      console.error(`calendar: one booking not synced for tenant ${c.tenantId}: ${codeOf(err)}`);
      refused++;
    }
  };
  for (const l of after.orphans) {
    if (Date.now() > stopAt) return { refused, finished: false };
    await attempt(async () => {
      await google((t) => deleteEvent(t, l.eventId, REQUEST_MS));
      await db.delete(calendarLinks).where(eq(calendarLinks.eventId, l.eventId));
    });
  }
  // Cancellations first: they free time in the calendar.
  const rows = [...after.rows].sort((x, y) => Number(y.status === "cancelled") - Number(x.status === "cancelled"));
  for (const a of rows) {
    if (Date.now() > stopAt) return { refused, finished: false };
    const link = after.byId.get(eventIdFor(a.id));
    if (a.status === "cancelled") {
      if (link ? link.pushed !== "cancelled" : inGoogle.has(eventIdFor(a.id))) {
        await attempt(async () => {
          await google((t) => deleteEvent(t, eventIdFor(a.id), REQUEST_MS));
          if (link) await db.update(calendarLinks).set({ pushed: "cancelled" }).where(eq(calendarLinks.eventId, link.eventId));
        });
      }
    } else if (LIVE.includes(a.status) && link?.pushed !== "cancelled" && link?.pushed !== pushKey(a)) {
      await attempt(() => push(google, c, biz, a, link, inGoogle.get(eventIdFor(a.id)) ?? null, busy));
    }
  }
  return { refused, finished: true };
}

const pushKey = (a: Appointment) => `${timeKey(a.startsAt, a.endsAt)}/${a.status}`;
/** A customer who asked to move still holds the slot, shown as tentative. */
const timesOf = (a: Appointment): EventTimes => ({ start: a.startsAt, end: a.endsAt, tentative: a.status === "pending" });

type Biz = { tz: string; hours: BusinessHours[]; tenant: typeof tenants.$inferSelect };

async function push(
  google: Google, c: Connection, biz: Biz, a: Appointment, link: Link | undefined, e: CalendarEvent | null, busy: [number, number][],
): Promise<void> {
  const eventId = eventIdFor(a.id);
  if (!link) {
    // Booked while Google couldn't be asked, or the owner added something the
    // same moment. Older bookings are left alone: they may well be in there by hand.
    const clash = a.createdAt > c.connectedAt && busy.some(([s, end]) => s < a.endsAt.getTime() && end > a.startsAt.getTime());
    // Written before the event, so an event never exists that we have no record of.
    await db.transaction(async (tx) => {
      const [added] = await tx.insert(calendarLinks).values({
        eventId, tenantId: c.tenantId, connectionId: c.id, appointmentId: a.id,
        ...(clash ? { flag: "clash" satisfies Flag, flaggedAt: new Date() } : {}),
      }).onConflictDoNothing().returning();
      if (added && clash) await tellTeam(tx, biz, a, "clash", `the ${a.service} booked for ${say(a.startsAt, biz.tz)} clashes with something in your Google Calendar`);
    });
  }

  let result: "added" | "exists" | "moved" | "missing" | "changed" = "exists";
  if (!link?.pushed) {
    const contact = await db.query.contacts.findFirst({ where: eq(contacts.id, a.contactId) });
    result = await google((t) => insertEvent(t, eventId, {
      ...timesOf(a),
      summary: `${a.service} — ${whoIsComing(a.notes, contact?.displayName ?? contact?.primaryPhone ?? "Customer")}`,
      description: [
        contact?.primaryPhone ? `Phone: ${contact.primaryPhone}` : null, a.notes ? `Notes: ${a.notes}` : null,
        "Booked by your assistant. Move or delete it here and the booking follows; you'll be reminded to tell the customer.",
      ].filter(Boolean).join("\n"),
    }, REQUEST_MS));
  }
  if (result === "exists") {
    const there = e ?? await google((t) => getEvent(t, eventId, biz.tz, REQUEST_MS));
    // With its etag, so a change the owner makes this very second isn't overwritten.
    result = await google((t) => moveEvent(t, eventId, there?.etag ?? null, timesOf(a), REQUEST_MS));
  }
  if (result === "changed") return; // the next pass sees what the owner did
  await db.update(calendarLinks)
    .set(result === "missing" ? { pushed: null, googleTime: null } : { pushed: pushKey(a), googleTime: timeKey(a.startsAt, a.endsAt) })
    .where(eq(calendarLinks.eventId, eventId));
}

/* ── The owner moved or deleted a booking in Google ────────────────────── */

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
      payload: { appointmentId: a.id, by: "owner via Google Calendar", from: a.startsAt.toISOString(), ...(kind === "moved" ? { to: e.start.toISOString() } : {}) },
    });
    if (!movedBack) {
      await tellTeam(tx, biz, a, `${kind}:${e.time}`, kind === "deleted"
        ? `their ${a.service} on ${was} was deleted in Google Calendar, so it is cancelled. They haven't been told`
        : kind === "all_day" ? `their ${a.service} on ${was} was made an all-day event in Google Calendar. The booking keeps its time`
        : `their ${a.service} was moved in Google Calendar from ${was} to ${say(e.start, biz.tz)}. They haven't been told` +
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
