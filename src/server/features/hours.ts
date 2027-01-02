import { and, eq, gt, inArray } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { z } from "zod";
import { db, appointments, events, locations, tenants, type BusinessHours } from "@/server/db";
import { checkHours, longestOpening, sortHours, tooLong } from "@/server/core/ways";
import { serviceLengths } from "./prices";

/**
 * Changing opening hours after setup, from /settings, by the rules /setup uses.
 *
 * The booking code reads the hours each time it offers or books, so a change
 * affects only what is offered from then on. Bookings already made are never
 * moved or cancelled; the owner is told how many now fall outside the hours.
 */

export const HoursSchema = z.array(z.object({ day: z.number().int().min(0).max(6), open: z.string().max(5), close: z.string().max(5) })).max(28);

export type Outside = { count: number; first: string };
export type HoursSaved = { ok: true; hours: BusinessHours[]; outside: Outside | null } | { ok: false; errors: Record<string, string> };

const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Is a booking inside the hours from start to end? Openings that touch count as one. */
export function insideHours(start: Date, end: Date, hours: BusinessHours[], tz: string): boolean {
  const from = formatInTimeZone(start, tz, "yyyy-MM-dd");
  // The evening before too: 12:30 AM belongs to a place that opened then.
  const openings = [-1, 0, 1].flatMap((d) => {
    const date = plusDays(from, d), weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    return hours.filter((h) => h.day === weekday).map((h) => ({
      open: fromZonedTime(`${date}T${h.open}:00`, tz),
      close: fromZonedTime(`${h.close === "24:00" || h.close <= h.open ? plusDays(date, 1) : date}T${h.close.replace("24:", "00:")}:00`, tz),
    }));
  });
  for (let at = start; at < end;) {
    const now = openings.find((o) => o.open <= at && at < o.close);
    if (!now) return false;
    at = now.close;
  }
  return true;
}

/** Saves one location's hours, all or nothing. `was` is what the owner was looking at: a save over newer hours is refused. */
export async function saveHours(tenantId: string, locationId: string, raw: unknown, was: unknown): Promise<HoursSaved> {
  const fail = (errors: Record<string, string>): HoursSaved => ({ ok: false, errors });
  const parsed = HoursSchema.safeParse(raw), seen = HoursSchema.safeParse(was);
  if (!parsed.success || !seen.success || !z.string().uuid().safeParse(locationId).success) return fail({ hours: "That doesn't look right. Load the page again." });
  if (!parsed.data.length) return fail({ hours: "Open at least one day, or the assistant has no times to offer." });
  const errors = checkHours(parsed.data);
  if (Object.keys(errors).length) return fail(errors);
  const hours = sortHours(parsed.data);

  return db.transaction(async (tx) => {
    // The lock savePrices takes too, so a longer service and a shorter day can't both pass.
    const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for("no key update");
    const all = await tx.query.locations.findMany({ where: eq(locations.tenantId, tenantId) });
    const here = all.find((l) => l.id === locationId);
    if (!tenant || !here) return fail({ hours: "This location isn't there any more. Load the page again." });
    if (JSON.stringify(sortHours(here.hours)) !== JSON.stringify(sortHours(seen.data))) {
      return fail({ hours: "These hours changed somewhere else since you opened them. Nothing was saved. Load the page again, then make your change." });
    }

    const longest = longestOpening([...hours, ...all.filter((l) => l.id !== here.id).flatMap((l) => l.hours)]);
    const stuck = (await serviceLengths(tx, tenantId)).filter((s) => tooLong(Number(s.minutes), longest));
    if (stuck.length) {
      const names = stuck.slice(0, 3).map((s) => `${s.name} (${s.minutes} minutes)`).join(", ") + (stuck.length > 3 ? ` and ${stuck.length - 3} more` : "");
      return fail({ hours: `Your longest opening would be ${longest} minutes, too short to book ${names}. Keep a longer opening, or first change how long ${stuck.length === 1 ? "it takes" : "they take"} under Services and prices.` });
    }

    await tx.update(locations).set({ hours }).where(and(eq(locations.id, here.id), eq(locations.tenantId, tenantId)));

    const upcoming = (await tx.query.appointments.findMany({
      where: and(eq(appointments.tenantId, tenantId), inArray(appointments.status, ["confirmed", "pending"]), gt(appointments.startsAt, new Date())),
      orderBy: (a, { asc }) => asc(a.startsAt),
      // One with no location is this one's only when there is no other.
    })).filter((a) => a.locationId === here.id || (a.locationId === null && all.length === 1));
    const out = upcoming.filter((a) => !insideHours(a.startsAt, a.endsAt, hours, here.timezone));
    await tx.insert(events).values({ tenantId, type: "hours_changed", payload: { locationId: here.id, was: here.hours, now: hours, bookingsOutside: out.length } });
    return { ok: true, hours, outside: out.length ? { count: out.length, first: formatInTimeZone(out[0].startsAt, here.timezone, "EEEE d MMMM 'at' h:mm a") } : null };
  });
}
