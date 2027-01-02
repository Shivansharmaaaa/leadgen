import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { and, asc, eq, gt, lt, ne, or, sql } from "drizzle-orm";
import { accountAccess, accountInvites, accounts, accountSessions, db, tenants } from "@/server/db";

/**
 * People's own sign-ins.
 *
 * Nobody gets into a business without a one-use link made by someone already
 * in it (or by the operator). Whoever makes the link also reads it, so a link
 * proves nothing about the email address in it. Two rules follow:
 *
 * - An invitation to an email that already has an account adds the business
 *   only after that account's own password is given. Otherwise inviting a
 *   rival's address would open the rival's business.
 * - Only the operator can make a new-password link, for the same reason.
 */

export type Role = "owner" | "staff";
export const ACCOUNT_COOKIE = "lg_account";
export const ACCOUNT_TTL_SECONDS = 14 * 86400;
const INVITE_MS = 7 * 86400_000, RESET_MS = 86400_000;
const MAX_TRIES = 10;
export const MIN_PASSWORD = 10;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Done<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const TOKEN = /^[\w-]{43}$/;

export function cleanEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) ? email : null;
}

/* ── Passwords ──────────────────────────────────────────────────────────── */

const COST = { N: 2 ** 15, r: 8, p: 1 };
const derive = (password: string, salt: Buffer, o: ScryptOptions) => new Promise<Buffer>((resolve, reject) =>
  scrypt(password.normalize("NFKC"), salt, 32, { ...o, maxmem: 128 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64url"), (await derive(password, salt, COST)).toString("base64url")].join("$");
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, N, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = await derive(password, Buffer.from(salt, "base64url"), { N: Number(N), r: Number(r), p: Number(p) });
  return got.length === want.length && timingSafeEqual(got, want);
}

function passwordProblem(password: string, email: string): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password.length > 200) return "Keep it under 200 characters.";
  if (password.toLowerCase() === email || new Set(password).size < 4) return "That's too easy to guess. A few unrelated words work well.";
  return null;
}

let decoy: Promise<string> | undefined;
export const WRONG = "That email and password don't match. After several wrong tries, sign-in pauses for 15 minutes.";

/**
 * Each try is counted before the password is looked at, in one statement, so
 * many guesses sent at once can't all slip under the limit. An unknown email
 * takes as long and says the same.
 */
async function checkPassword(email: string, password: string): Promise<string | null> {
  const paused = sql`${accounts.failedAt} > now() - interval '15 minutes'`;
  const [account] = await db.update(accounts)
    .set({ failedLogins: sql`case when ${paused} then ${accounts.failedLogins} + 1 else 1 end`, failedAt: sql`now()` })
    .where(and(eq(accounts.email, email), or(lt(accounts.failedLogins, MAX_TRIES), sql`not coalesce(${paused}, false)`))).returning();
  const right = await verifyPassword(password.slice(0, 200), account?.passwordHash ?? await (decoy ??= hashPassword(newToken())));
  if (!account || !right) return null;
  await db.update(accounts).set({ failedLogins: 0, failedAt: null }).where(eq(accounts.id, account.id));
  return account.id;
}

/* ── Sessions ───────────────────────────────────────────────────────────── */

async function openSession(tx: Tx | typeof db, accountId: string): Promise<string> {
  const token = newToken();
  await tx.delete(accountSessions).where(lt(accountSessions.expiresAt, new Date()));
  await tx.insert(accountSessions).values({ tokenHash: sha(token), accountId, expiresAt: new Date(Date.now() + ACCOUNT_TTL_SECONDS * 1000) });
  return token;
}

export async function signIn(email: string, password: string): Promise<Done<{ token: string }>> {
  const id = await checkPassword(email.trim().toLowerCase(), password);
  return id ? { ok: true, token: await openSession(db, id) } : { ok: false, error: WRONG };
}

export async function signOut(token: string | undefined): Promise<void> {
  if (token) await db.delete(accountSessions).where(eq(accountSessions.tokenHash, sha(token)));
}

export async function accountFor(token: string | undefined): Promise<{ id: string; email: string } | null> {
  if (!token || !TOKEN.test(token)) return null;
  const [row] = await db.select({ id: accounts.id, email: accounts.email }).from(accountSessions)
    .innerJoin(accounts, eq(accounts.id, accountSessions.accountId))
    .where(and(eq(accountSessions.tokenHash, sha(token)), gt(accountSessions.expiresAt, new Date())));
  return row ?? null;
}

/** Signs out everywhere else too. */
export async function changePassword(accountId: string, current: string, next: string): Promise<Done<{ token: string }>> {
  const account = await db.query.accounts.findFirst({ where: eq(accounts.id, accountId) });
  if (!account) return { ok: false, error: "Sign in again." };
  const problem = passwordProblem(next, account.email);
  if (problem) return { ok: false, error: problem };
  if (await checkPassword(account.email, current) !== accountId) return { ok: false, error: "Your current password isn't right." };
  const passwordHash = await hashPassword(next);
  return db.transaction(async (tx) => {
    await tx.update(accounts).set({ passwordHash }).where(eq(accounts.id, accountId));
    await tx.delete(accountSessions).where(eq(accountSessions.accountId, accountId));
    return { ok: true, token: await openSession(tx, accountId) };
  });
}

/* ── Who can see a business ─────────────────────────────────────────────── */

export async function listPeople(tenantId: string) {
  const [people, waiting] = await Promise.all([
    db.select({ id: accounts.id, email: accounts.email, role: accountAccess.role }).from(accountAccess)
      .innerJoin(accounts, eq(accounts.id, accountAccess.accountId))
      .where(eq(accountAccess.tenantId, tenantId)).orderBy(asc(accounts.email)),
    db.select({ id: accountInvites.id, email: accountInvites.email, role: accountInvites.role }).from(accountInvites)
      .where(and(eq(accountInvites.tenantId, tenantId), gt(accountInvites.expiresAt, new Date()))).orderBy(asc(accountInvites.email)),
  ]);
  return { people, waiting };
}

/** Everything that changes who owns a business waits its turn here, so two removals can't leave it with no owner. */
const lockTenant = async (tx: Tx, tenantId: string) =>
  (await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for("no key update")).length > 0;

const accessOf = (tx: Tx, tenantId: string, email: string) => tx.select({ id: accounts.id }).from(accountAccess)
  .innerJoin(accounts, eq(accounts.id, accountAccess.accountId)).where(and(eq(accountAccess.tenantId, tenantId), eq(accounts.email, email)));

/** Returns the token once. Inviting the same address again replaces the earlier link. `by`: the owner asking, or null for the operator. */
export async function invite(tenantId: string, rawEmail: string, role: string, by: string | null): Promise<Done<{ token: string; email: string }>> {
  const email = cleanEmail(rawEmail);
  if (!email) return { ok: false, error: "Enter a full email address." };
  if (role !== "owner" && role !== "staff") return { ok: false, error: "Choose what they can do." };
  const token = newToken();
  return db.transaction(async (tx) => {
    if (!(await lockTenant(tx, tenantId))) return { ok: false, error: "This business isn't there any more." };
    if ((await accessOf(tx, tenantId, email)).length) return { ok: false, error: "They can already sign in here." };
    // Asked again under the lock: they may have been removed since the page checked.
    if (by && (await tx.query.accountAccess.findFirst({ where: and(eq(accountAccess.tenantId, tenantId), eq(accountAccess.accountId, by)) }))?.role !== "owner") {
      return { ok: false, error: "Only an owner can invite people." };
    }
    const row = { tokenHash: sha(token), role: role as Role, invitedBy: by, expiresAt: new Date(Date.now() + INVITE_MS) };
    await tx.insert(accountInvites).values({ ...row, tenantId, email })
      .onConflictDoUpdate({ target: [accountInvites.tenantId, accountInvites.email], set: row });
    return { ok: true, token, email };
  });
}

export async function cancelInvite(tenantId: string, id: string): Promise<void> {
  await db.delete(accountInvites).where(and(eq(accountInvites.id, id), eq(accountInvites.tenantId, tenantId)));
}

/** Operator only; the caller checks. */
export async function newPasswordLink(tenantId: string, accountId: string): Promise<Done<{ token: string; email: string }>> {
  const [person] = await db.select({ email: accounts.email }).from(accountAccess).innerJoin(accounts, eq(accounts.id, accountAccess.accountId))
    .where(and(eq(accountAccess.tenantId, tenantId), eq(accountAccess.accountId, accountId)));
  if (!person) return { ok: false, error: "They can't sign in here any more." };
  const token = newToken();
  await db.transaction(async (tx) => {
    await tx.delete(accountInvites).where(eq(accountInvites.accountId, accountId));
    await tx.insert(accountInvites).values({ tokenHash: sha(token), email: person.email, accountId, expiresAt: new Date(Date.now() + RESET_MS) });
  });
  return { ok: true, token, email: person.email };
}

/** Takes effect on their next click. An account left with no business is deleted. */
export async function removeAccess(tenantId: string, accountId: string, byOperator: boolean): Promise<Done> {
  return db.transaction(async (tx): Promise<Done> => {
    await lockTenant(tx, tenantId);
    // Held so an invitation being accepted right now can't be lost with the account.
    await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for("update");
    const mine = and(eq(accountAccess.tenantId, tenantId), eq(accountAccess.accountId, accountId));
    const row = await tx.query.accountAccess.findFirst({ where: mine });
    if (!row) return { ok: true };
    if (row.role === "owner" && !byOperator && !(await tx.query.accountAccess.findFirst({
      where: and(eq(accountAccess.tenantId, tenantId), eq(accountAccess.role, "owner"), ne(accountAccess.accountId, accountId)),
    }))) return { ok: false, error: "They're the only owner. Invite another owner first." };
    await tx.delete(accountAccess).where(mine);
    // Or they could come back through a link they made for themselves earlier.
    await tx.delete(accountInvites).where(and(eq(accountInvites.tenantId, tenantId), eq(accountInvites.invitedBy, accountId)));
    if (!(await tx.query.accountAccess.findFirst({ where: eq(accountAccess.accountId, accountId) }))) {
      await tx.delete(accounts).where(eq(accounts.id, accountId));
    }
    return { ok: true };
  });
}

/* ── Opening a link ─────────────────────────────────────────────────────── */

const liveInvite = (token: string) => and(eq(accountInvites.tokenHash, sha(token)), gt(accountInvites.expiresAt, new Date()));

/** What the page behind the link says. Opening it uses nothing up. */
export async function readInvite(token: string) {
  if (!TOKEN.test(token)) return null;
  const inv = await db.query.accountInvites.findFirst({ where: liveInvite(token) });
  if (!inv) return null;
  const [tenant, account] = await Promise.all([
    inv.tenantId ? db.query.tenants.findFirst({ where: eq(tenants.id, inv.tenantId) }) : undefined,
    db.query.accounts.findFirst({ where: eq(accounts.email, inv.email), columns: { id: true } }),
  ]);
  return {
    email: inv.email, role: inv.role, business: tenant ? tenant.settings?.businessName ?? tenant.name : null,
    /** reset: choose a new password. join: give the one they have. create: choose their first. */
    kind: inv.accountId ? "reset" as const : account ? "join" as const : "create" as const,
  };
}

export async function acceptInvite(token: string, password: string): Promise<Done<{ token: string; slug: string | null }>> {
  const gone = { ok: false as const, error: "This link has been used or has run out. Ask for a new one." };
  const seen = await readInvite(token);
  if (!seen) return gone;
  let hash = "", proven: string | null = null;
  if (seen.kind === "join") {
    proven = await checkPassword(seen.email, password);
    if (!proven) return { ok: false, error: "That isn't the password for this email. After several wrong tries, sign-in pauses for 15 minutes." };
  } else {
    const problem = passwordProblem(password, seen.email);
    if (problem) return { ok: false, error: problem };
    hash = await hashPassword(password);
  }
  return db.transaction(async (tx) => {
    // Deleting it is the claim: of two people opening it at once, one gets in.
    const [inv] = await tx.delete(accountInvites).where(liveInvite(token)).returning();
    if (!inv) return gone;
    if (inv.accountId) {
      await tx.update(accounts).set({ passwordHash: hash, failedLogins: 0, failedAt: null }).where(eq(accounts.id, inv.accountId));
      await tx.delete(accountSessions).where(eq(accountSessions.accountId, inv.accountId));
      return { ok: true, token: await openSession(tx, inv.accountId), slug: null };
    }
    let accountId = proven;
    if (!accountId) {
      const [made] = await tx.insert(accounts).values({ email: inv.email, passwordHash: hash }).onConflictDoNothing().returning({ id: accounts.id });
      // Someone made the account a moment ago. Its own password is needed now, so put the link back.
      if (!made) {
        await tx.insert(accountInvites).values(inv);
        return { ok: false, error: "This email has just been given an account. Load the page again and use its password." };
      }
      accountId = made.id;
    } else if (!(await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for("update")).length) {
      return gone;
    }
    await tx.insert(accountAccess).values({ accountId, tenantId: inv.tenantId!, role: inv.role! }).onConflictDoNothing();
    const tenant = await tx.query.tenants.findFirst({ where: eq(tenants.id, inv.tenantId!) });
    return { ok: true, token: await openSession(tx, accountId), slug: tenant?.slug ?? null };
  });
}
