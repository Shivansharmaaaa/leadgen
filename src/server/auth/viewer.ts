import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { accountAccess, db, tenants } from "@/server/db";
import { currentTenantSlug } from "@/server/settings";
import { ACCOUNT_COOKIE, accountFor, type Role } from "./accounts";
import { SESSION_COOKIE, verifySession } from "./session";

/**
 * Who is asking, and which business they may see.
 *
 * Every owner page, action and API that shows or changes a business gets it
 * from here, never from an id or a slug in the request alone. The middleware
 * can't read the database, so for a person's own account this is the lock and
 * not the second one: auth:test fails if a page or action skips it.
 */

/** Which business they last chose. A preference only: it grants nothing. */
export const BUSINESS_COOKIE = "lg_business";

export type Viewer = { kind: "operator"; label: "operator" } | { kind: "account"; id: string; email: string; label: string };
type Tenant = typeof tenants.$inferSelect;
export type Business = { viewer: Viewer; tenant: Tenant; role: Role };
type Jar = (name: string) => string | undefined;

/** Outside a request there are no cookies, and so nobody is signed in. */
async function requestJar(): Promise<Jar> {
  try {
    const jar = await cookies();
    return (name) => jar.get(name)?.value;
  } catch {
    return () => undefined;
  }
}

export async function getViewer(jar?: Jar): Promise<Viewer | null> {
  const read = jar ?? await requestJar();
  const account = await accountFor(read(ACCOUNT_COOKIE));
  if (account) return { kind: "account", ...account, label: account.email };
  const password = process.env.ADMIN_PASSWORD;
  const operator = password ? await verifySession(read(SESSION_COOKIE), password) : process.env.NODE_ENV !== "production";
  return operator ? { kind: "operator", label: "operator" } : null;
}

const isDemo = (t: Tenant) => Boolean((t.settings as { demo?: unknown } | null)?.demo);

/** The businesses they can switch between. The operator's own list leaves out demos. */
export async function businessesFor(viewer: Viewer): Promise<{ tenant: Tenant; role: Role }[]> {
  if (viewer.kind === "operator") {
    return (await db.query.tenants.findMany({ orderBy: asc(tenants.name) })).filter((t) => !isDemo(t)).map((tenant) => ({ tenant, role: "owner" }));
  }
  return db.select({ tenant: tenants, role: accountAccess.role }).from(accountAccess)
    .innerJoin(tenants, eq(tenants.id, accountAccess.tenantId))
    .where(eq(accountAccess.accountId, viewer.id)).orderBy(asc(tenants.name), asc(tenants.id));
}

/** Their role in one business, looked up now, or null for none. */
export async function roleIn(viewer: Viewer, tenantId: string): Promise<Role | null> {
  if (viewer.kind === "operator") return "owner";
  const row = await db.query.accountAccess.findFirst({ where: and(eq(accountAccess.accountId, viewer.id), eq(accountAccess.tenantId, tenantId)) });
  return row?.role ?? null;
}

export const enough = (role: Role | null, needed: Role) => role === "owner" || (role === "staff" && needed === "staff");

async function chosen(viewer: Viewer, read: Jar): Promise<Business | null> {
  const wanted = read(BUSINESS_COOKIE);
  if (viewer.kind === "operator") {
    const bySlug = (slug: string) => db.query.tenants.findFirst({ where: eq(tenants.slug, slug) });
    const tenant = (wanted && await bySlug(wanted)) || await bySlug(currentTenantSlug());
    return tenant ? { viewer, tenant, role: "owner" } : null;
  }
  const mine = await businessesFor(viewer);
  const pick = mine.find((b) => b.tenant.slug === wanted) ?? mine[0];
  return pick ? { viewer, ...pick } : null;
}

/** For an action or a route: null means refuse. */
export async function businessFor(needed: Role, jar?: Jar): Promise<Business | null> {
  const read = jar ?? await requestJar();
  const viewer = await getViewer(read);
  const b = viewer && await chosen(viewer, read);
  return b && enough(b.role, needed) ? b : null;
}

/** For a server action. */
export async function requireBusiness(needed: Role): Promise<Business> {
  const b = await businessFor(needed);
  if (!b) throw new Error("sign in required");
  return b;
}

/** For a page that belongs to no one business: prospects, demos, setup, the voice demo. */
export async function pageOperator(path: string): Promise<void> {
  const viewer = await getViewer();
  if (!viewer) redirect(`/login?operator=1&next=${encodeURIComponent(path)}`);
  if (viewer.kind !== "operator") redirect("/dashboard");
}

/** The same for an API: what to answer instead, or null to carry on. */
export async function refuseUnlessOperator(): Promise<Response | null> {
  return (await getViewer())?.kind === "operator" ? null : Response.json({ error: "sign in required" }, { status: 401 });
}

/** For a page: sends them where they can do something about it. Null only when the operator has no business yet. */
export async function pageBusiness(path: string, needed: Role = "staff"): Promise<Business | null> {
  const read = await requestJar();
  const viewer = await getViewer(read);
  if (!viewer) redirect(`/login?next=${encodeURIComponent(path)}`);
  const b = await chosen(viewer, read);
  if (!b) {
    if (viewer.kind === "operator") return null;
    redirect("/account");
  }
  if (!enough(b.role, needed)) redirect("/dashboard");
  return b;
}
