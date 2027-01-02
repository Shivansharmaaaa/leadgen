import { and, asc, eq, gte, lt, ne } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { db, appointments, contacts } from "@/server/db";

/** Midnight to midnight on the business's clock: 23 or 25 hours when the clocks change. */
export function businessDay(now: Date, timezone: string): { from: Date; to: Date } {
  const date = formatInTimeZone(now, timezone, "yyyy-MM-dd");
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
  return { from: fromZonedTime(`${date}T00:00:00`, timezone), to: fromZonedTime(`${next}T00:00:00`, timezone) };
}

/** Today's bookings in time order, however long ago they were made. Cancelled ones are left out. */
export async function todaysBookings(tenantId: string, timezone: string, now = new Date()) {
  const { from, to } = businessDay(now, timezone);
  return db.select({
    id: appointments.id, startsAt: appointments.startsAt, service: appointments.service, status: appointments.status,
    customerConfirmedAt: appointments.customerConfirmedAt, rescheduleRequestedAt: appointments.rescheduleRequestedAt,
    notes: appointments.notes, name: contacts.displayName, phone: contacts.primaryPhone,
  }).from(appointments)
    .innerJoin(contacts, and(eq(contacts.id, appointments.contactId), eq(contacts.tenantId, tenantId)))
    .where(and(eq(appointments.tenantId, tenantId), ne(appointments.status, "cancelled"),
      gte(appointments.startsAt, from), lt(appointments.startsAt, to)))
    .orderBy(asc(appointments.startsAt));
}
