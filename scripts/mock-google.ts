import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fromZonedTime } from "date-fns-tz";

/**
 * Enough of Google's OAuth and Calendar API, on 127.0.0.1, to be wrong in the
 * ways the real one is: slow, down, rate limited, answering after the caller
 * has gone, refusing a token it accepted a minute ago. Behaviour follows the
 * public reference (ids, 409/410/412, tombstones, page tokens, partial fields).
 */

type Time = { dateTime?: string; date?: string | null };
export type MockEvent = {
  id: string; etag: string; status: string; summary?: string; description?: string; start: Time; end: Time;
  transparency?: string; eventType?: string; attendees?: { self?: boolean; responseStatus?: string; email?: string }[];
  /** Start dates of a repeating event's occurrences; the list shows these instead of the event. */
  repeats?: Time[];
};

export class Account {
  events = new Map<string, MockEvent>();
  refreshTokens = new Set<string>();
  accessTokens = new Set<string>();
  constructor(readonly email: string, readonly timeZone = "America/New_York") {}

  add(e: Partial<MockEvent> & { start: Time; end: Time }): MockEvent {
    const made = { id: randomUUID().replace(/-/g, ""), status: "confirmed", summary: "Private appointment title", ...e, etag: etag() };
    this.events.set(made.id, made);
    return made;
  }
  /** What the owner does in Google's own app. */
  edit(id: string, patch: Partial<MockEvent>): void {
    Object.assign(this.events.get(id)!, patch, { etag: etag() });
  }
  live(): MockEvent[] {
    return [...this.events.values()].filter((e) => e.status !== "cancelled");
  }
}

let n = 0;
const etag = () => `"${++n}"`;

export type Seen = { method: string; path: string; query: URLSearchParams; token: string | null; form: URLSearchParams; status: number };

export class MockGoogle {
  origin = "";
  seen: Seen[] = [];
  /** Per request: answer with this instead, or "lost" (done, then the line drops), "stuck" (done, but no answer comes), or "hang" (nothing). */
  fault: ((r: { method: string; path: string; body: string }) => { status: number; reason: string } | "lost" | "stuck" | "hang" | null) | null = null;
  delayMs = 0;
  pageSize = 2500;
  expiresIn = 3600;
  /** Runs just before a write is applied: the owner editing at the same second. */
  beforeWrite: (() => void) | null = null;
  private codes = new Map<string, { account: Account; challenge: string; redirectUri: string; scope: string; refresh: boolean }>();
  private accounts: Account[] = [];
  private server = createServer((req, res) => void this.handle(req, res).catch((err) => { console.error("mock google", err); res.destroy(); }));

  constructor(readonly client: { id: string; secret: string }) {}

  async start(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop(): void { this.server.closeAllConnections(); this.server.close(); }
  account(email: string, tz?: string): Account { const a = new Account(email, tz); this.accounts.push(a); return a; }

  /** The owner agreeing on Google's page. Returns the code Google would send back. */
  consent(url: string, account: Account, o: { scope?: string; refresh?: boolean } = {}): string {
    const q = new URL(url).searchParams;
    const code = `code-${randomUUID()}`;
    this.codes.set(code, {
      account, challenge: q.get("code_challenge")!, redirectUri: q.get("redirect_uri")!,
      scope: o.scope ?? q.get("scope")!, refresh: o.refresh ?? (q.get("access_type") === "offline" && q.get("prompt") === "consent"),
    });
    return code;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url!, this.origin);
    const token = req.headers.authorization?.replace(/^Bearer /, "") ?? null;
    const isForm = (req.headers["content-type"] ?? "").includes("form");
    const entry: Seen = { method: req.method!, path: url.pathname, query: url.searchParams, token, form: new URLSearchParams(isForm ? raw : ""), status: 0 };
    this.seen.push(entry);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));

    const fault = this.fault?.({ method: req.method!, path: url.pathname, body: raw }) ?? null;
    if (fault === "hang") return;
    const answer = fault && typeof fault === "object" ? apiError(fault.status, fault.reason)
      : url.pathname === "/token" ? this.token(entry.form)
      : url.pathname === "/revoke" ? this.revoke(entry.form)
      : this.calendar(req, url, token, raw);
    entry.status = answer.status;
    if (fault === "lost") { res.destroy(); return; }
    if (fault === "stuck") return;
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
  }

  private token(f: URLSearchParams) {
    const oauthError = (status: number, error: string) => ({ status, body: { error, error_description: `secret-detail ${f.get("refresh_token") ?? ""}` } as unknown });
    if (f.get("client_id") !== this.client.id || f.get("client_secret") !== this.client.secret) return oauthError(401, "invalid_client");
    const access = (a: Account) => { const t = `ya29.${randomUUID()}`; a.accessTokens.add(t); return t; };
    if (f.get("grant_type") === "authorization_code") {
      const c = this.codes.get(f.get("code") ?? "");
      this.codes.delete(f.get("code") ?? "");
      const proof = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
      if (!c || c.challenge !== proof || c.redirectUri !== f.get("redirect_uri")) return oauthError(400, "invalid_grant");
      const refresh = `1//${randomUUID()}`;
      c.account.refreshTokens.add(refresh);
      return { status: 200, body: { access_token: access(c.account), expires_in: this.expiresIn, scope: c.scope, token_type: "Bearer", ...(c.refresh ? { refresh_token: refresh } : {}) } as unknown };
    }
    const owner = this.accounts.find((a) => a.refreshTokens.has(f.get("refresh_token") ?? ""));
    if (!owner) return oauthError(400, "invalid_grant");
    return { status: 200, body: { access_token: access(owner), expires_in: this.expiresIn, token_type: "Bearer" } as unknown };
  }

  private revoke(f: URLSearchParams) {
    const owner = this.accounts.find((a) => a.refreshTokens.has(f.get("token") ?? "") || a.accessTokens.has(f.get("token") ?? ""));
    if (!owner) return { status: 400, body: { error: "invalid_token" } as unknown };
    owner.refreshTokens.clear(); owner.accessTokens.clear();
    return { status: 200, body: {} as unknown };
  }

  private calendar(req: IncomingMessage, url: URL, token: string | null, raw: string): { status: number; body?: unknown } {
    const account = this.accounts.find((a) => token && a.accessTokens.has(token));
    if (!account) return apiError(401, "authError");
    const base = "/calendars/primary/events";
    if (!url.pathname.startsWith(base)) return apiError(404, "notFound");
    const id = url.pathname.slice(base.length + 1);
    const event = account.events.get(id);

    if (req.method === "GET" && !id) {
      const q = url.searchParams;
      const at = (t: Time) => (t.dateTime ? new Date(t.dateTime) : fromZonedTime(`${t.date}T00:00:00`, account.timeZone));
      const min = new Date(q.get("timeMin")!), max = new Date(q.get("timeMax")!);
      const shown = account.live().flatMap((e) => {
        if (!e.repeats || q.get("singleEvents") !== "true") return [e];
        const length = at(e.end).getTime() - at(e.start).getTime();
        return e.repeats.map((s, i) => ({ ...e, id: `${e.id}_${i}`, start: s, end: { dateTime: new Date(at(s).getTime() + length).toISOString() } }));
      }).filter((e) => at(e.end) > min && at(e.start) < max);
      const from = Number(q.get("pageToken") ?? 0), size = Math.min(this.pageSize, Number(q.get("maxResults") ?? 250));
      const fields = q.get("fields")?.match(/items\((.*)\)$/)?.[1].replace(/\([^)]*\)/g, "").split(",");
      return { status: 200, body: {
        summary: account.email,
        items: shown.slice(from, from + size).map((e) => pick(e, fields)),
        ...(from + size < shown.length ? { nextPageToken: String(from + size) } : {}),
      } };
    }
    if (req.method === "GET") return event ? { status: 200, body: pick(event, url.searchParams.get("fields")?.replace(/\([^)]*\)/g, "").split(",")) } : apiError(404, "notFound");

    this.beforeWrite?.();
    if (req.method === "POST") {
      const e = JSON.parse(raw) as MockEvent;
      if (!/^[a-v0-9]{5,1024}$/.test(e.id)) return apiError(400, "invalid");
      if (account.events.has(e.id)) return apiError(409, "duplicate");
      account.events.set(e.id, { ...e, etag: etag() });
      return { status: 200, body: { id: e.id } };
    }
    if (!event) return apiError(404, "notFound");
    if (req.method === "DELETE") {
      if (event.status === "cancelled") return apiError(410, "deleted");
      account.edit(id, { status: "cancelled" });
      return { status: 204 };
    }
    if (req.headers["if-match"] && req.headers["if-match"] !== event.etag) return apiError(412, "conditionNotMet");
    const patch = JSON.parse(raw) as Partial<MockEvent>;
    for (const k of ["start", "end"] as const) if (patch[k]?.date === null) delete patch[k]!.date;
    account.edit(id, patch);
    return { status: 200, body: { id } };
  }
}

function pick(e: MockEvent, fields: string[] | undefined): unknown {
  return fields ? Object.fromEntries(Object.entries(e).filter(([k]) => fields.includes(k))) : e;
}

function apiError(status: number, reason: string): { status: number; body: unknown } {
  return { status, body: { error: { code: status, message: "Something that quotes the request", errors: [{ domain: "calendar", reason }] } } };
}
