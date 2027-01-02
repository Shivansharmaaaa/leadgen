import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { seal, unseal } from "./secrets";

/**
 * What the calendar sync needs from a calendar, and the parts of connecting
 * that are the same for all of them. Nothing here or in google.ts and
 * outlook.ts knows about the database.
 */

export type ProviderId = "google" | "outlook";

export type OAuthConfig = { clientId: string; clientSecret: string; redirectUri: string; appUrl: string };

export type CalendarProvider = {
  id: ProviderId;
  /** "Google Calendar", and "Google" for whoever runs it. */
  name: string; company: string;
  /** Null until everything it needs is set, which the settings page shows as "not set up". */
  config(): OAuthConfig | null;
  signInUrl(cfg: OAuthConfig, state: string, challenge: string): string;
  exchangeCode(cfg: OAuthConfig, code: string, verifier: string): Promise<Tokens>;
  refreshTokens(cfg: OAuthConfig, refreshToken: string, timeoutMs: number): Promise<Tokens>;
  granted(t: Tokens): boolean;
  /** Null when they have no way for us to hand access back. */
  revokeToken: ((token: string) => Promise<boolean>) | null;
  listEvents(token: string, from: Date, to: Date, tz: string, timeoutMs: number): Promise<{ name: string | null; events: CalendarEvent[] }>;
  /** Null: this calendar has never had it. Deleted: cancelled is true. */
  getEvent(token: string, id: string, tz: string, timeoutMs: number): Promise<CalendarEvent | null>;
  /** `key` is ours. "exists" means an earlier try got through; `id` is what the calendar calls it. */
  insertEvent(token: string, key: string, e: NewEvent, attempt: string, timeoutMs: number): Promise<{ result: "added" | "exists"; id: string }>;
  moveEvent(token: string, id: string, etag: string | null, t: EventTimes, timeoutMs: number): Promise<"moved" | "missing" | "changed">;
  deleteEvent(token: string, id: string, timeoutMs: number): Promise<void>;
  /** Only for a calendar that makes up its own ids. */
  ownIds?: {
    /** Which calendar this is, so connecting a different account is noticed. */
    account(token: string, timeoutMs: number): Promise<{ id: string; name: string | null }>;
    find(token: string, key: string, timeoutMs: number): Promise<string | null>;
    /** Our key on each of these events that has one, from an earlier connection. */
    keysOf(token: string, ids: Set<string>, timeoutMs: number): Promise<Map<string, string>>;
  };
};

/**
 * revoked:  the owner must connect again
 * auth:     the access token was refused; a refresh may fix it
 * config:   this deployment's app registration is set up wrong
 * retry:    down, slow or rate limited
 * rejected: this one request is wrong; others may be fine
 */
export type CalendarErrorKind = "revoked" | "auth" | "config" | "retry" | "rejected";

export class CalendarError extends Error {
  constructor(readonly kind: CalendarErrorKind, readonly status: number, readonly code: string) {
    super(`calendar: ${code}`);
  }
}

export type Body = Record<string, unknown> | null;

export async function call(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: Body }> {
  try {
    // A redirect would carry the token with it, so it is an error.
    const res = await fetch(url, { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
    const text = await res.text();
    let body: Body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* an HTML error page */ }
    return { status: res.status, body };
  } catch (err) {
    throw new CalendarError("retry", 0, (err as Error)?.name === "TimeoutError" ? "timeout" : "unreachable");
  }
}

/* ── Connecting ────────────────────────────────────────────────────────── */

export const CONNECT_TTL_SECONDS = 600;
/** One each, so an answer from one can't be used for the other. */
export const connectCookie = (p: ProviderId) => `lg_${p}`;
const cookieContext = (p: ProviderId) => `${p}-connect`;

/** Lax, not Strict: the owner is sent back from another site, and Strict would withhold it. */
export function connectCookieOptions(p: ProviderId, cfg: OAuthConfig) {
  return {
    httpOnly: true, sameSite: "lax" as const, secure: cfg.appUrl.startsWith("https:"),
    path: `/settings/${p}`, maxAge: CONNECT_TTL_SECONDS,
  };
}

/**
 * Where to send the owner, and the sealed cookie that proves the answer is
 * theirs: it holds the state, the PKCE verifier and which business started.
 */
export function beginConnect(p: CalendarProvider, cfg: OAuthConfig, tenantId: string, now = Date.now()): { url: string; cookie: string } {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  return {
    url: p.signInUrl(cfg, state, createHash("sha256").update(verifier).digest("base64url")),
    cookie: seal(JSON.stringify({ state, verifier, tenantId, expires: now + CONNECT_TTL_SECONDS * 1000 }), cookieContext(p.id)),
  };
}

/** The PKCE verifier, only if this answer belongs to a connect this tenant started in this browser. */
export function checkState(p: ProviderId, cookie: string | undefined, state: string | null, tenantId: string, now = Date.now()): string | null {
  const opened = cookie && state ? unseal(cookie, cookieContext(p)) : null;
  if (!opened) return null;
  const saved = JSON.parse(opened) as { state: string; verifier: string; tenantId: string; expires: number };
  const a = Buffer.from(saved.state), b = Buffer.from(state!);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return saved.tenantId === tenantId && saved.expires > now ? saved.verifier : null;
}

export type Tokens = { accessToken: string; expiresAt: Date; refreshToken: string | null; scopes: string[] };

/* ── Events ────────────────────────────────────────────────────────────── */

export type CalendarEvent = {
  id: string;
  etag: string | null;
  cancelled: boolean;
  /** "start/end": UTC for a timed event, plain dates for an all-day one. Comparable with timeKey(). */
  time: string;
  allDay: boolean;
  start: Date;
  end: Date;
  /** Takes up the owner's time: not marked free, not declined, not a birthday. */
  blocks: boolean;
};

/** Google drops fractions of a second, so they must not count as a difference. */
export function timeKey(start: Date, end: Date): string {
  const s = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000).toISOString();
  return `${s(start)}/${s(end)}`;
}

export type EventTimes = { start: Date; end: Date; tentative: boolean };
export type NewEvent = EventTimes & { summary: string; description: string };
