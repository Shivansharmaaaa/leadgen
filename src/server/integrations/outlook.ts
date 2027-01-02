import { fromZonedTime } from "date-fns-tz";
import {
  call, CalendarError, timeKey, type Body, type CalendarEvent, type CalendarProvider, type EventTimes, type NewEvent, type OAuthConfig, type Tokens,
} from "./calendar-provider";
import { encryptionReady } from "./secrets";

/**
 * Microsoft's sign-in and the Outlook calendar (Microsoft Graph), for work and
 * personal accounts. Errors carry a short code, never Microsoft's response.
 *
 * Unlike Google, Outlook makes up an event's id, so our key for the booking
 * travels on the event as a named property, and an add looks for it first.
 */

/** Microsoft has nothing narrower that can write: this covers every calendar the owner has, though we only use the main one. */
const GRAPH_SCOPE = "https://graph.microsoft.com/Calendars.ReadWrite";
const SCOPE = `offline_access ${GRAPH_SCOPE}`;

const MICROSOFT = {
  auth: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  graph: "https://graph.microsoft.com/v1.0/me",
};
let urls = MICROSOFT;

/** Tests only, and only to this machine: see google.ts. */
export function pointAtTestOutlook(origin: string | null): void {
  if (origin === null) { urls = MICROSOFT; return; }
  if (process.env.NODE_ENV === "production") throw new Error("the test Outlook server is not available in production");
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(origin)) throw new Error("the test Outlook server must be on 127.0.0.1");
  urls = { auth: `${origin}/authorize`, token: `${origin}/token`, graph: `${origin}/v1.0/me` };
}

export function outlookConfig(): OAuthConfig | null {
  const clientId = process.env.MICROSOFT_CLIENT_ID?.trim();
  const clientSecret = process.env.MICROSOFT_CLIENT_SECRET?.trim();
  const appUrl = process.env.APP_URL?.trim().replace(/\/$/, "");
  if (!clientId || !clientSecret || !appUrl || !URL.canParse(appUrl) || !encryptionReady()) return null;
  return { clientId, clientSecret, appUrl, redirectUri: `${appUrl}/settings/outlook/callback` };
}

/** Microsoft's own short reason, only if it looks like one. */
function reason(body: Body): string {
  const e = body?.error as string | { code?: unknown } | undefined;
  const r = typeof e === "string" ? e : e?.code;
  return typeof r === "string" && /^[\w.-]{1,60}$/.test(r) ? r : "";
}

function apiError(status: number, body: Body): CalendarError {
  const why = reason(body), code = why || `http_${status}`;
  if (status === 401) return new CalendarError("auth", status, code);
  if (status === 408 || status === 429 || status >= 500) return new CalendarError("retry", status, code);
  if (status === 403 && /AccessDenied|insufficient|Authorization/i.test(why)) return new CalendarError("revoked", status, code);
  return new CalendarError("rejected", status, code);
}

/* ── OAuth ─────────────────────────────────────────────────────────────── */

function signInUrl(cfg: OAuthConfig, state: string, challenge: string): string {
  const url = new URL(urls.auth);
  url.search = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: "code", response_mode: "query", scope: SCOPE, state,
    code_challenge: challenge, code_challenge_method: "S256",
    // People have a work and a personal account in one browser; let them say which.
    prompt: "select_account",
  }).toString();
  return url.toString();
}

async function tokenRequest(params: Record<string, string>, timeoutMs: number): Promise<Tokens> {
  const { status, body } = await call(urls.token, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...params, scope: SCOPE }).toString(),
  }, timeoutMs);
  if (status !== 200) {
    const why = reason(body);
    if (status === 429 || status >= 500 || why === "temporarily_unavailable") throw new CalendarError("retry", status, why || `http_${status}`);
    // The owner has to sign in again: access ended, or their company wants another step.
    const owner = /^(invalid_grant|interaction_required|consent_required|login_required)$/.test(why);
    throw new CalendarError(owner ? "revoked" : "config", status, why || `http_${status}`);
  }
  if (typeof body?.access_token !== "string") throw new CalendarError("retry", status, "no_access_token");
  return {
    accessToken: body.access_token,
    expiresAt: new Date(Date.now() + (Number(body.expires_in) || 3600) * 1000),
    // A new one comes with every refresh, and takes the old one's place.
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null,
    scopes: String(body.scope ?? "").split(" "),
  };
}

/* ── Events ────────────────────────────────────────────────────────────── */

const headers = (token: string, etag?: string | null) => ({
  authorization: `Bearer ${token}`,
  // Without the second, moving an event to another folder changes its id.
  prefer: `outlook.timezone="UTC", IdType="ImmutableId"`,
  ...(etag ? { "if-match": etag } : {}),
});
const sending = (token: string, etag?: string | null) => ({ ...headers(token, etag), "content-type": "application/json" });

/** When, and whether it counts as busy. Titles, guests and text are never asked for. */
const EVENT_FIELDS = "id,start,end,isAllDay,showAs,isCancelled,responseStatus,type";
const DAY_MS = 86_400_000;
const MAX_PAGES = 20;

/** "2027-01-05T09:00:00.0000000", in UTC because we asked for it. */
function utc(t: unknown): Date {
  const { dateTime, timeZone } = (t ?? {}) as { dateTime?: unknown; timeZone?: unknown };
  // Any other zone would be read as the wrong time, so it counts as unreadable.
  return typeof dateTime === "string" && timeZone === "UTC" ? new Date(`${dateTime.slice(0, 19)}Z`) : new Date(NaN);
}

function parseEvent(raw: Record<string, unknown>, tz: string): CalendarEvent | null {
  let start = utc(raw.start), end = utc(raw.end);
  if (typeof raw.id !== "string" || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const allDay = raw.isAllDay === true;
  let time = timeKey(start, end);
  if (allDay) {
    // A date, not a moment. Microsoft doesn't say whether asking for UTC shifts
    // its midnight, so take the nearest: right either way from Hawaii to India.
    const date = (d: Date) => new Date(Math.round(d.getTime() / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
    const [from, to] = [date(start), date(end)];
    time = `${from}/${to}`;
    start = fromZonedTime(`${from}T00:00:00`, tz);
    end = fromZonedTime(`${to}T00:00:00`, tz);
  }
  return {
    id: raw.id, etag: typeof raw["@odata.etag"] === "string" ? raw["@odata.etag"] : null, cancelled: false, allDay, start, end, time,
    blocks: end > start && raw.isCancelled !== true && raw.showAs !== "free" && raw.showAs !== "workingElsewhere" &&
      (raw.responseStatus as { response?: unknown } | undefined)?.response !== "declined",
  };
}

/** Every item of a list, following Microsoft's links to the next page. */
async function pages(token: string, first: string, timeoutMs: number): Promise<Record<string, unknown>[]> {
  const deadline = Date.now() + timeoutMs, items: Record<string, unknown>[] = [];
  let url = first;
  for (let n = 0; n < MAX_PAGES; n++) {
    const { status, body } = await call(url, { headers: headers(token) }, deadline - Date.now());
    if (status !== 200) throw apiError(status, body);
    if (!Array.isArray(body?.value)) throw new CalendarError("retry", status, "unreadable");
    items.push(...(body.value as Record<string, unknown>[]));
    const next = body["@odata.nextLink"];
    if (typeof next !== "string") return items;
    // The token goes wherever this link points.
    if (!URL.canParse(next) || new URL(next).origin !== new URL(urls.graph).origin) throw new CalendarError("retry", 0, "strange_link");
    url = next;
  }
  // Half a calendar would offer times that are taken.
  throw new CalendarError("rejected", 0, "too_many_events");
}

async function listEvents(token: string, from: Date, to: Date, tz: string, timeoutMs: number) {
  const q = new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $select: EVENT_FIELDS, $top: "1000" });
  const raw = await pages(token, `${urls.graph}/calendar/calendarView?${q}`, timeoutMs);
  const events = raw.map((r) => parseEvent(r, tz));
  // Better the last known busy times than offering one we couldn't read.
  if (events.includes(null)) throw new CalendarError("retry", 200, "unreadable");
  return { name: null, events: events as CalendarEvent[] };
}

const eventUrl = (id: string) => `${urls.graph}/events/${encodeURIComponent(id)}`;

/** Only asked about events that were in this calendar, so one that isn't there has been deleted. */
async function getEvent(token: string, id: string, tz: string, timeoutMs: number): Promise<CalendarEvent | null> {
  const { status, body } = await call(`${eventUrl(id)}?${new URLSearchParams({ $select: EVENT_FIELDS })}`, { headers: headers(token) }, timeoutMs);
  const deleted = (e?: CalendarEvent): CalendarEvent =>
    ({ id, etag: null, allDay: false, start: new Date(0), end: new Date(0), time: "", ...e, cancelled: true, blocks: false });
  if (status === 404) return deleted();
  if (status !== 200 || !body) throw apiError(status, body);
  const e = parseEvent(body, tz);
  if (!e) throw new CalendarError("rejected", status, "unreadable");
  // The list shows a repeating event's days, never the event itself.
  if (body.type === "seriesMaster") return e;
  // A deleted event sits in Deleted Items, or the owner has put it in another
  // calendar, and either may still answer to its id. Only the calendar knows.
  const { events } = await listEvents(token, new Date(e.start.getTime() - DAY_MS), new Date(e.end.getTime() + DAY_MS), tz, timeoutMs);
  return events.find((x) => x.id === id) ?? deleted(e);
}

/* ── Our key on an event ───────────────────────────────────────────────── */

const KEY_PROPERTY = "String {7c0b2a54-3f0e-4d0b-9d53-5f6f1f6f2b1a} Name LeadgenBooking";
const withKey = (test: string) => `singleValueExtendedProperties/Any(ep: ep/id eq '${KEY_PROPERTY}' and ${test})`;
const ours = (token: string, test: string, timeoutMs: number) =>
  pages(token, `${urls.graph}/events?${new URLSearchParams({ $filter: withKey(test), $select: "id", $top: "100" })}`, timeoutMs);

async function find(token: string, key: string, timeoutMs: number): Promise<string | null> {
  const [found] = await ours(token, `ep/value eq '${key}'`, timeoutMs);
  return typeof found?.id === "string" ? found.id : null;
}

async function keysOf(token: string, ids: Set<string>, timeoutMs: number): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  for (const { id } of await ours(token, "startswith(ep/value,'lg')", timeoutMs)) {
    if (typeof id !== "string" || !ids.has(id)) continue;
    const q = new URLSearchParams({ $select: "id", $expand: `singleValueExtendedProperties($filter=id eq '${KEY_PROPERTY}')` });
    const { status, body } = await call(`${eventUrl(id)}?${q}`, { headers: headers(token) }, timeoutMs);
    if (status === 404) continue;
    if (status !== 200) throw apiError(status, body);
    const value = (body?.singleValueExtendedProperties as { value?: unknown }[] | undefined)?.[0]?.value;
    if (typeof value === "string") keys.set(id, value);
  }
  return keys;
}

/* ── Writing ───────────────────────────────────────────────────────────── */

const at = (d: Date) => ({ dateTime: d.toISOString().slice(0, 19), timeZone: "UTC" });
const timesOf = (t: EventTimes) => ({ start: at(t.start), end: at(t.end), isAllDay: false, showAs: t.tentative ? "tentative" : "busy" });

async function insertEvent(token: string, key: string, e: NewEvent, attempt: string, timeoutMs: number): Promise<{ result: "added" | "exists"; id: string }> {
  const there = await find(token, key, timeoutMs);
  if (there) return { result: "exists", id: there };
  const { status, body } = await call(`${urls.graph}/calendar/events`, {
    method: "POST", headers: sending(token), body: JSON.stringify({
      ...timesOf(e), subject: e.summary, body: { contentType: "text", content: e.description },
      singleValueExtendedProperties: [{ id: KEY_PROPERTY, value: key }],
      // For a try that is still on its way when we look and don't find it.
      transactionId: `${key}-${attempt}`,
    }),
  }, timeoutMs);
  if (status === 409) {
    const now = await find(token, key, timeoutMs);
    if (now) return { result: "exists", id: now };
  }
  if (status < 200 || status >= 300) throw apiError(status, body);
  if (typeof body?.id !== "string") throw new CalendarError("retry", status, "no_id");
  return { result: "added", id: body.id };
}

async function moveEvent(token: string, id: string, etag: string | null, t: EventTimes, timeoutMs: number): Promise<"moved" | "missing" | "changed"> {
  const { status, body } = await call(eventUrl(id), { method: "PATCH", headers: sending(token, etag), body: JSON.stringify(timesOf(t)) }, timeoutMs);
  if (status === 404) return "missing";
  if (status === 412) return "changed";
  if (status < 200 || status >= 300) throw apiError(status, body);
  return "moved";
}

async function deleteEvent(token: string, id: string, timeoutMs: number): Promise<void> {
  const { status, body } = await call(eventUrl(id), { method: "DELETE", headers: headers(token) }, timeoutMs);
  if (status === 404 || status === 410) return;
  if (status < 200 || status >= 300) throw apiError(status, body);
}

export const outlook: CalendarProvider = {
  id: "outlook", name: "Outlook Calendar", company: "Microsoft",
  config: outlookConfig, signInUrl,
  exchangeCode: (cfg, code, verifier) => tokenRequest({
    grant_type: "authorization_code", code, code_verifier: verifier,
    client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri,
  }, 10_000),
  refreshTokens: (cfg, refreshToken, ms) => tokenRequest({
    grant_type: "refresh_token", refresh_token: refreshToken, client_id: cfg.clientId, client_secret: cfg.clientSecret,
  }, ms),
  // Said as the full address or the short name.
  granted: (t) => t.scopes.some((s) => /(^|\/)Calendars\.ReadWrite$/i.test(s)),
  // Microsoft can only sign someone out of everything, which isn't ours to do.
  revokeToken: null,
  listEvents, getEvent, insertEvent, moveEvent, deleteEvent,
  ownIds: {
    find, keysOf,
    account: async (token, ms) => {
      const { status, body } = await call(`${urls.graph}/calendar`, { headers: headers(token) }, ms);
      if (status !== 200) throw apiError(status, body);
      if (typeof body?.id !== "string") throw new CalendarError("retry", status, "unreadable");
      const address = (body.owner as { address?: unknown } | undefined)?.address;
      return { id: body.id, name: typeof address === "string" ? address : null };
    },
  },
};
