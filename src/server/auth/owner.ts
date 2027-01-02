import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, verifySession } from "./session";
import { getViewer } from "./viewer";

/**
 * The operator only (ADMIN_PASSWORD), for what belongs to no one business:
 * prospects, demos and setting up a business. Anything about one business
 * uses requireBusiness in viewer.ts.
 *
 * For server actions. The middleware already guards the page they post to;
 * this is the second lock, so an action stays protected even if a route is
 * ever moved out from under the matcher.
 */
export async function requireOwner(): Promise<void> {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    if (process.env.NODE_ENV !== "production") return;
    throw new Error("ADMIN_PASSWORD is not set");
  }
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!(await verifySession(token, password))) throw new Error("sign in required");
}

/**
 * For a page that belongs to no one business. Middleware guards it too, but
 * can be skipped on some versions of Next, so the page asks for itself.
 */
export async function operatorPage(path: string): Promise<void> {
  const viewer = await getViewer();
  if (!viewer) redirect(`/login?operator=1&next=${encodeURIComponent(path)}`);
  if (viewer.kind !== "operator") redirect("/dashboard");
}
