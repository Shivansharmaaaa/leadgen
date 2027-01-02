import { fromZonedTime } from "date-fns-tz";
import {
  call, CalendarError, timeKey, type Body, type CalendarEvent, type CalendarProvider, type EventTimes, type OAuthConfig, type Tokens,
} from "./calendar-provider";
import { encryptionReady } from "./secrets";

/**
 * Google's OAuth and Calendar endpoints, and nothing about tenants or the
 * database. Errors carry a short code, never Google's response: a body can
 * quote a token or an event.
 */

/** Read and write events on calendars the owner owns. No sharing, settings, contacts or email. */
export const SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";

const GOOGLE = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  events: "https://www.googleapis.com/calendar/v3/calendars/primary/events",
};
let urls = GOOGLE;

/**
 * Tests only. A function rather than an environment variable, so no setting on
 * a deployment can send an owner's tokens anywhere but Google; and even here
 * only to this machine.
 */
export function pointAtTestServer(origin: string | null): void {
  if (origin === null) { urls = GOOGLE; return; }
  if (process.env.NODE_ENV === "production") throw new Error("the test Google server is not available in production");
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(origin)) throw new Error("the test Google server must be on 127.0.0.1");
  urls = { auth: `${origin}/auth`, token: `${origin}/token`, revoke: `${origin}/revoke`, events: `${origin}/calendars/primary/events` };
}

/** Null until everything it needs is set, which the settings page shows as "not set up". */
export function googleConfig(): OAuthConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const appUrl = process.env.APP_URL?.trim().replace(/\/$/, "");
  if (!clientId || !clientSecret || !appUrl || !URL.canParse(appUrl) || !encryptionReady()) return null;
  return { clientId, clientSecret, appUrl, redirectUri: `${appUrl}/settings/google/callback` };
}

/** Google's own short reason, only if it looks like one. */
function reason(body: Body): string {
  const e = body?.error as string | { status?: unknown; errors?: { reason?: unknown }[] } | undefined;
  const r = typeof e === "string" ? e : e?.errors?.[0]?.reason ?? e?.status;
  return typeof r === "string" && /^[\w-]{1,60}$/.test(r) ? r : "";
}

function apiError(status: number, body: Body): CalendarError {
  const why = reason(body);
  const code = why || `http_${status}`;
  if (status === 401) return new CalendarError("auth", status, code);
  if (status === 408 || status === 429 || status >= 500) return new CalendarError("retry", status, code);
  if (status === 403) {
    if (/rateLimit|quota/i.test(why)) return new CalendarError("retry", status, code);
    if (/insufficient|scope/i.test(why)) return new CalendarError("revoked", status, code);
    if (/accessNotConfigured|SERVICE_DISABLED/i.test(why)) return new CalendarError("config", status, code);
  }
  return new CalendarError("rejected", status, code);
}

/* ── OAuth ─────────────────────────────────────────────────────────────── */

function signInUrl(cfg: OAuthConfig, state: string, challenge: string): string {
  const url = new URL(urls.auth);
  url.search = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: "code", scope: SCOPE, state,
    code_challenge: challenge, code_challenge_method: "S256",
    // Without both, Google gives no refresh token the second time someone connects.
    access_type: "offline", prompt: "consent",
  }).toString();
  return url.toString();
}

async function tokenRequest(params: Record<string, string>, timeoutMs: number): Promise<Tokens> {
  const { status, body } = await call(urls.token, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString(),
  }, timeoutMs);
  if (status !== 200) {
    const why = reason(body);
    if (status === 429 || status >= 500) throw new CalendarError("retry", status, why || `http_${status}`);
    throw new CalendarError(why === "invalid_grant" ? "revoked" : "config", status, why || `http_${status}`);
  }
  if (typeof body?.access_token !== "string") throw new CalendarError("retry", status, "no_access_token");
  return {
    accessToken: body.access_token,
    expiresAt: new Date(Date.now() + (Number(body.expires_in) || 3600) * 1000),
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null,
    scopes: String(body.scope ?? "").split(" "),
  };
}

export function exchangeCode(cfg: OAuthConfig, code: string, verifier: string): Promise<Tokens> {
  return tokenRequest({
    grant_type: "authorization_code", code, code_verifier: verifier,
    client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri,
  }, 10_000);
}

export function refreshTokens(cfg: OAuthConfig, refreshToken: string, timeoutMs: number): Promise<Tokens> {
  return tokenRequest({
    grant_type: "refresh_token", refresh_token: refreshToken, client_id: cfg.clientId, client_secret: cfg.clientSecret,
  }, timeoutMs);
}

/** True if Google took the access away (or it was already gone). */
export async function revokeToken(token: string): Promise<boolean> {
  try {
    const { status, body } = await call(urls.revoke, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }).toString(),
    }, 4_000);
    return status === 200 || reason(body) === "invalid_token";
  } catch {
    return false;
  }
}

/* ── Events ────────────────────────────────────────────────────────────── */

/** Titles, guests and descriptions are never asked for: only when, and whether it counts as busy. */
const EVENT_FIELDS = "id,etag,status,start,end,transparency,eventType,attendees(self,responseStatus)";

type RawTime = { date?: string; dateTime?: string } | undefined;

function parseEvent(raw: Record<string, unknown>, tz: string): CalendarEvent | null {
  const start = raw.start as RawTime, end = raw.end as RawTime;
  const cancelled = raw.status === "cancelled";
  const allDay = Boolean(start?.date);
  // "5 July, all day" is the business's 5 July, 23 or 25 hours long when the clocks change.
  const at = (t: RawTime) => (t?.dateTime ? new Date(t.dateTime) : t?.date ? fromZonedTime(`${t.date}T00:00:00`, tz) : new Date(NaN));
  const s = at(start), e = at(end);
  const timed = !Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime());
  if (typeof raw.id !== "string" || (!timed && !cancelled)) return null;
  const attendees = (raw.attendees ?? []) as { self?: boolean; responseStatus?: string }[];
  return {
    id: raw.id, etag: typeof raw.etag === "string" ? raw.etag : null, cancelled, allDay, start: s, end: e,
    time: !timed ? "" : allDay ? `${start!.date}/${end!.date}` : timeKey(s, e),
    blocks: timed && !cancelled && e > s && raw.transparency !== "transparent" &&
      raw.eventType !== "workingLocation" && raw.eventType !== "birthday" &&
      !attendees.some((a) => a.self && a.responseStatus === "declined"),
  };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const MAX_PAGES = 20;

/** Every event overlapping the range, repeats expanded. The timeout covers all pages together. */
export async function listEvents(
  token: string, from: Date, to: Date, tz: string, timeoutMs: number,
): Promise<{ name: string | null; events: CalendarEvent[] }> {
  const deadline = Date.now() + timeoutMs;
  const events: CalendarEvent[] = [];
  let name: string | null = null, page: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const q = new URLSearchParams({
      timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", maxResults: "2500", maxAttendees: "1",
      fields: `summary,nextPageToken,items(${EVENT_FIELDS})`, ...(page ? { pageToken: page } : {}),
    });
    const { status, body } = await call(`${urls.events}?${q}`, { headers: auth(token) }, deadline - Date.now());
    if (status !== 200) throw apiError(status, body);
    if (!body || (body.items !== undefined && !Array.isArray(body.items))) throw new CalendarError("retry", status, "unreadable");
    if (typeof body.summary === "string") name = body.summary;
    for (const raw of (body.items ?? []) as Record<string, unknown>[]) {
      const e = parseEvent(raw, tz);
      if (e) events.push(e);
    }
    page = typeof body.nextPageToken === "string" ? body.nextPageToken : undefined;
    if (!page) return { name, events };
  }
  // Half a calendar would offer times that are taken.
  throw new CalendarError("rejected", 0, "too_many_events");
}

/** Null when this calendar has never had it. A deleted one comes back with cancelled: true. */
export async function getEvent(token: string, id: string, tz: string, timeoutMs: number): Promise<CalendarEvent | null> {
  const q = new URLSearchParams({ fields: EVENT_FIELDS, maxAttendees: "1" });
  const { status, body } = await call(`${urls.events}/${id}?${q}`, { headers: auth(token) }, timeoutMs);
  if (status === 404) return null;
  if (status !== 200 || !body) throw apiError(status, body);
  return parseEvent(body, tz);
}

const statusOf = (t: EventTimes) => (t.tentative ? "tentative" : "confirmed");
const write = (token: string, etag?: string | null) =>
  ({ ...auth(token), "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) });

/** "exists" means an earlier try got through. The id is ours, so a retry can't add a second event. */
export async function insertEvent(
  token: string, id: string, e: EventTimes & { summary: string; description: string }, timeoutMs: number,
): Promise<"added" | "exists"> {
  const { status, body } = await call(`${urls.events}?sendUpdates=none&fields=id`, {
    method: "POST", headers: write(token), body: JSON.stringify({
      id, summary: e.summary, description: e.description, status: statusOf(e),
      start: { dateTime: e.start.toISOString() }, end: { dateTime: e.end.toISOString() },
    }),
  }, timeoutMs);
  if (status === 409) return "exists";
  if (status < 200 || status >= 300) throw apiError(status, body);
  return "added";
}

/** Times and status only, so the owner's own edits to the title and notes stay. */
export async function moveEvent(
  token: string, id: string, etag: string | null, t: EventTimes, timeoutMs: number,
): Promise<"moved" | "missing" | "changed"> {
  const { status, body } = await call(`${urls.events}/${id}?sendUpdates=none&fields=id`, {
    method: "PATCH", headers: write(token, etag), body: JSON.stringify({
      status: statusOf(t),
      // The null clears the all-day form, in case the owner had made it one.
      start: { dateTime: t.start.toISOString(), date: null }, end: { dateTime: t.end.toISOString(), date: null },
    }),
  }, timeoutMs);
  if (status === 404) return "missing";
  if (status === 412) return "changed";
  if (status < 200 || status >= 300) throw apiError(status, body);
  return "moved";
}

export async function deleteEvent(token: string, id: string, timeoutMs: number): Promise<void> {
  const { status, body } = await call(`${urls.events}/${id}?sendUpdates=none`, { method: "DELETE", headers: auth(token) }, timeoutMs);
  if (status === 404 || status === 410) return;
  if (status < 200 || status >= 300) throw apiError(status, body);
}

/** Google lets us choose an event's id, so ours is the only one there is. */
export const google: CalendarProvider = {
  id: "google", name: "Google Calendar", company: "Google",
  config: googleConfig, signInUrl, exchangeCode, refreshTokens, revokeToken,
  granted: (t) => t.scopes.includes(SCOPE),
  listEvents, getEvent, moveEvent, deleteEvent,
  insertEvent: async (token, key, e, _attempt, ms) => ({ result: await insertEvent(token, key, e, ms), id: key }),
};
