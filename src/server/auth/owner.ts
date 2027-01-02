import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, verifySession } from "./session";

/**
 * The operator only (ADMIN_PASSWORD), for what belongs to no one business:
 * prospects, demos, setting up a business and the voice demo. Anything about
 * one business uses viewer.ts.
 *
 * The middleware guards these paths too, but requests have been able to skip
 * it, so each page, action and route asks here. Kept apart from viewer.ts,
 * which brings in code that can send: /prospects must never load that.
 */
async function isOperator(): Promise<boolean> {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return process.env.NODE_ENV !== "production";
  try {
    return await verifySession((await cookies()).get(SESSION_COOKIE)?.value, password);
  } catch {
    return false; // outside a request there are no cookies, and so nobody is signed in
  }
}

/** For a server action. */
export async function requireOwner(): Promise<void> {
  if (!(await isOperator())) throw new Error("sign in required");
}

/** For a page. */
export async function pageOperator(path: string): Promise<void> {
  if (!(await isOperator())) redirect(`/login?operator=1&next=${encodeURIComponent(path)}`);
}

/** For an API: what to answer instead, or null to carry on. */
export async function refuseUnlessOperator(): Promise<Response | null> {
  return (await isOperator()) ? null : Response.json({ error: "sign in required" }, { status: 401 });
}
