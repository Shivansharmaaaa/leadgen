import { sql } from "drizzle-orm";
import type { Db } from "@/server/db";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * One change at a time to a business's appointment times. Anything that checks
 * a slot and then fills it, or moves a booking, takes this first: two callers
 * asking for the same slot at once both found it free. Held until the
 * transaction ends, so never wait on the network inside one.
 */
export async function lockBookings(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`bookings:${tenantId}`}, 0))`);
}
