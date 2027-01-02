import { and, desc, eq, sql } from "drizzle-orm";
import { NOT_A_NAME } from "@/server/core/extract";
import { db, events } from "@/server/db";

/**
 * Who a booking is for, when it isn't the customer: "Leo", or "daughter" if
 * no name was given. bookAppointment writes it in two places. The record of
 * the booking is exact, and is what a text to the customer uses. The first
 * line of the notes ("For Leo.") is there at once and needs no lookup, and is
 * enough for the owner's own lists.
 */
export async function bookedFor(a: { id: string; tenantId: string; contactId: string }): Promise<string | null> {
  const made = await db.query.events.findFirst({
    columns: { payload: true }, orderBy: desc(events.createdAt),
    where: and(eq(events.tenantId, a.tenantId), eq(events.contactId, a.contactId), eq(events.type, "appointment_booked"), sql`${events.payload}->>'appointmentId' = ${a.id}`),
  });
  return String((made?.payload as { for?: unknown } | undefined)?.for ?? "").trim() || null;
}

export function forInNotes(notes: string | null): string | null {
  const m = notes?.match(/^For (?:their ([a-zé]+(?: [a-zé]+)?)|([A-Z][a-z'-]+(?: [A-Z][a-z'-]+)?))\.(?= |$)/);
  // "For Friday." is the assistant's own note, not somebody called Friday.
  if (m?.[2]?.split(" ").some((w) => NOT_A_NAME.has(w.toLowerCase()))) return null;
  return m?.[1] ?? m?.[2] ?? null;
}

/** "Leo (Dana Example)", "Dana Example's daughter": who is coming, and who to ring. */
export const whoIsComing = (notes: string | null, customer: string): string => {
  const person = forInNotes(notes);
  if (!person || person === customer) return customer;
  return /^[A-Z]/.test(person) ? `${person} (${customer})` : `${customer}'s ${person}`;
};

/** To the customer: "Leo", "your daughter". */
export const toThem = (person: string): string => (/^[A-Z]/.test(person) ? person : `your ${person}`);
