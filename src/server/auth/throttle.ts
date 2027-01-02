import { createHash } from "node:crypto";
import { lt, sql } from "drizzle-orm";
import { db, loginTries } from "@/server/db";

/**
 * Limits guesses at the operator's password. (A person's own account counts
 * its own, in accounts.ts.)
 *
 * By address, and for everyone together: an address can be made up where no
 * proxy sets it, and then only the second limit holds. Kept in the database,
 * because each copy of a deployment would otherwise count on its own.
 */
const WINDOW = sql`now() - interval '15 minutes'`;
export const TRIES_PER_ADDRESS = 10;
export const TRIES_IN_ALL = 200;

const keyFor = (address: string) => `operator:${createHash("sha256").update(address).digest("hex").slice(0, 32)}`;

/** Counted before the password is looked at, in one statement, so many at once can't slip under. */
async function count(key: string): Promise<number> {
  const [row] = await db.insert(loginTries).values({ key, tries: 1 }).onConflictDoUpdate({
    target: loginTries.key,
    set: {
      tries: sql`case when ${loginTries.since} > ${WINDOW} then ${loginTries.tries} + 1 else 1 end`,
      since: sql`case when ${loginTries.since} > ${WINDOW} then ${loginTries.since} else now() end`,
    },
  }).returning({ tries: loginTries.tries });
  return row.tries;
}

/** False when it's time to stop and wait. */
export async function mayTry(address: string): Promise<boolean> {
  if (await count(keyFor(address)) > TRIES_PER_ADDRESS) return false;
  await db.delete(loginTries).where(lt(loginTries.since, sql`now() - interval '1 day'`));
  return await count("operator:all") <= TRIES_IN_ALL;
}

/** The right password: this address starts again. */
export const clearTries = (address: string) => db.delete(loginTries).where(sql`${loginTries.key} = ${keyFor(address)}`);

/** The visitor's address as the proxy in front of us gives it. */
export const addressOf = (req: Request) =>
  req.headers.get("x-real-ip")?.trim() || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
