import { and, eq, sql } from "drizzle-orm";
import { addDays } from "date-fns";
import { db, appointments, calendarConnections, calendarLinks } from "@/server/db";
import type { CalendarEvent, CalendarProvider } from "./calendar-provider";
import { google } from "./google";
import { outlook } from "./outlook";
import { unseal } from "./secrets";

/**
 * What a live conversation needs from the owner's calendar, kept to one local
 * read. The calendar itself is asked only at the moment of booking, and a problem
 * here never stops a booking: the last busy times we saw decide instead, and
 * the next sync tells the owner if the two turn out to clash.
 */

/** A caller is waiting. Past this, book on what we last knew. */
const LIVE_CHECK_MS = 800;

type Busy = [start: number, end: number][];
const overlapping = (busy: Busy, from: Date, to: Date) => busy.filter(([s, e]) => s < to.getTime() && e > from.getTime());

/** A booking's key in the calendar, made from its id: Google's own id for the event, and a label on Outlook's. */
export function eventIdFor(appointmentId: string): string {
  return `lg${appointmentId.replace(/-/g, "")}`;
}

export function appointmentIdFrom(eventId: string): string | null {
  const m = eventId.match(/^lg([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/);
  return m ? m.slice(1).join("-") : null;
}

const connectionOf = (tenantId: string) =>
  db.query.calendarConnections.findFirst({ where: eq(calendarConnections.tenantId, tenantId) });

/** The owner's busy times from the last sync. No network. */
export async function calendarBusy(tenantId: string, from: Date, to: Date): Promise<{ start: Date; end: Date }[]> {
  try {
    const c = await connectionOf(tenantId);
    return overlapping(c?.busy ?? [], from, to).map(([s, e]) => ({ start: new Date(s), end: new Date(e) }));
  } catch (err) {
    console.error("calendar busy times unavailable:", (err as Error).message);
    return [];
  }
}

/** Is this slot still free in the owner's calendar, asking the calendar if it can answer in time? */
export async function slotFreeInCalendar(tenantId: string, start: Date, end: Date, tz: string): Promise<boolean> {
  try {
    const c = await connectionOf(tenantId);
    if (!c) return true;
    const lastKnown = overlapping(c.busy, start, end).length === 0;
    // Already known to be failing, or the token needs refreshing: don't make the caller wait to find out.
    const provider = c.provider === "outlook" ? outlook : google;
    if (!provider.config() || c.status !== "connected" || c.failures > 0) return lastKnown;
    if (!c.accessToken || !c.accessExpiresAt || c.accessExpiresAt.getTime() < Date.now() + 5_000) return lastKnown;
    const token = unseal(c.accessToken, tenantId);
    if (!token) return lastKnown;

    let events: CalendarEvent[];
    try {
      // A day either side: the calendar places an all-day event by the calendar's zone, we place it by the business's.
      ({ events } = await provider.listEvents(token, addDays(start, -1), addDays(end, 1), tz, LIVE_CHECK_MS));
    } catch {
      return lastKnown;
    }
    const inTheWay: CalendarEvent[] = [];
    for (const e of events) {
      if (e.blocks && e.start < end && e.end > start && !(await isSettledBooking(tenantId, provider, e))) inTheWay.push(e);
    }
    if (!inTheWay.length) return true;
    // Remember it, or the next check_availability offers the same slot again.
    const found: Busy = inTheWay.map((e) => [e.start.getTime(), e.end.getTime()]);
    await db.update(calendarConnections)
      .set({ busy: sql`${calendarConnections.busy} || ${JSON.stringify(found)}::jsonb`, nextSyncAt: new Date() })
      .where(eq(calendarConnections.id, c.id));
    return false;
  } catch (err) {
    console.error("calendar check failed:", (err as Error).message);
    return true;
  }
}

/**
 * Our own booking, whose appointment already blocks (or frees) its slot. One
 * the owner has just dragged somewhere else doesn't count: until the next sync
 * moves the appointment, only the event knows that time is taken.
 */
async function isSettledBooking(tenantId: string, provider: CalendarProvider, e: CalendarEvent): Promise<boolean> {
  if (provider.ownIds) {
    // One added this very second isn't known yet. It counts as busy until the next sync, and its booking holds the slot anyway.
    const known = await db.query.calendarLinks.findFirst({ where: and(eq(calendarLinks.remoteId, e.id), eq(calendarLinks.tenantId, tenantId)) });
    return Boolean(known) && (!known!.googleTime || known!.googleTime === e.time);
  }
  const appointmentId = appointmentIdFrom(e.id);
  if (!appointmentId) return false;
  const link = await db.query.calendarLinks.findFirst({
    where: and(eq(calendarLinks.eventId, e.id), eq(calendarLinks.tenantId, tenantId)),
  });
  if (link) return !link.googleTime || link.googleTime === e.time;
  return Boolean(await db.query.appointments.findFirst({
    columns: { id: true }, where: and(eq(appointments.id, appointmentId), eq(appointments.tenantId, tenantId)),
  }));
}

/** A booking changed: sync at the worker's next look instead of within the minute. Never throws. */
export async function nudgeCalendar(tenantId: string): Promise<void> {
  try {
    await db.update(calendarConnections).set({ nextSyncAt: new Date() }).where(eq(calendarConnections.tenantId, tenantId));
  } catch (err) {
    console.error("calendar nudge failed:", (err as Error).message);
  }
}
