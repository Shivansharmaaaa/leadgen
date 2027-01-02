import { ACCOUNT_COOKIE, ACCOUNT_TTL_SECONDS } from "./accounts";
import { SESSION_COOKIE } from "./session";
import { BUSINESS_COOKIE } from "./viewer";

const base = () => ({ sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" });
type Jar = { set(name: string, value: string, options: object): unknown };

/** One sign-in at a time: an account replaces the operator's, and the reverse is in the login route. */
export function setAccountCookie(jar: Jar, token: string) {
  jar.set(ACCOUNT_COOKIE, token, { ...base(), httpOnly: true, maxAge: ACCOUNT_TTL_SECONDS });
  jar.set(SESSION_COOKIE, "", { ...base(), httpOnly: true, maxAge: 0 });
}
export const clearAccountCookie = (jar: Jar) => jar.set(ACCOUNT_COOKIE, "", { ...base(), httpOnly: true, maxAge: 0 });
/** Readable by the page, so a tab can tell that another one switched business. It grants nothing. */
export const setBusinessCookie = (jar: Jar, slug: string) => jar.set(BUSINESS_COOKIE, slug, { ...base(), maxAge: 365 * 86400 });
