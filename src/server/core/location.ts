import { asc, eq } from "drizzle-orm";
import { db, locations } from "@/server/db";

/**
 * The location a business's calls and bookings use. Ordered, because without
 * it saving one location could change which came first, and the next caller
 * was booked into another branch. Settings lists them in the same order.
 */
export const mainLocation = (tenantId: string) =>
  db.query.locations.findFirst({ where: eq(locations.tenantId, tenantId), orderBy: [asc(locations.name), asc(locations.id)] });
