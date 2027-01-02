import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Enough of Microsoft's sign-in and Graph calendar, on 127.0.0.1, to be wrong in
 * the ways that matter. Follows the public reference. Where the reference is
 * silent (all-day times, a deleted event's id, a repeated transactionId) the
 * mock can do it either way, and the tests try both.
 */
type When = { dateTime: string; timeZone: string };
export type OutlookEvent = {
  id: string; "@odata.etag": string; subject: string; body?: { content: string }; start: When; end: When; isAllDay: boolean; showAs: string;
  isCancelled: boolean; responseStatus: { response: string }; type: string; transactionId?: string;
  singleValueExtendedProperties?: { id: string; value: string }[]; where: "calendar" | "deleted" | "other";
};
const z = (t: When) => new Date(`${t.dateTime.slice(0, 19)}Z`).getTime();
let n = 0;
const etag = () => `W/"${++n}"`;

export class Mailbox {
  events = new Map<string, OutlookEvent>();
  refresh = new Set<string>(); access = new Set<string>();
  readonly calendarId = `cal-${randomUUID()}`;
  constructor(readonly address: string, readonly hasMailbox = true) {}
  add(start: Date, end: Date, o: Partial<OutlookEvent> = {}): OutlookEvent {
    const t = (d: Date) => ({ dateTime: `${d.toISOString().slice(0, 19)}.0000000`, timeZone: "UTC" });
    // Ids with the characters real ones have: they go in a path.
    const e: OutlookEvent = { id: `AAk+/${randomUUID()}==`, subject: "Private title", start: t(start), end: t(end), isAllDay: false, showAs: "busy", isCancelled: false,
      responseStatus: { response: "organizer" }, type: "singleInstance", where: "calendar", ...o, "@odata.etag": etag() };
    this.events.set(e.id, e);
    return e;
  }
  edit(id: string, patch: Partial<OutlookEvent>) { Object.assign(this.events.get(id)!, patch, { "@odata.etag": etag() }); }
  move(id: string, start: Date, end: Date) { const t = (d: Date) => ({ dateTime: `${d.toISOString().slice(0, 19)}.0000000`, timeZone: "UTC" }); this.edit(id, { start: t(start), end: t(end) }); }
  live() { return [...this.events.values()].filter((e) => e.where === "calendar"); }
}

type Seen = { method: string; path: string; query: URLSearchParams; form: URLSearchParams; prefer: string; ifMatch?: string; body: string; status: number };

export class MockOutlook {
  origin = ""; seen: Seen[] = [];
  pageSize = 1000;
  /** A deleted event's id still answers, from Deleted Items. */
  deletedAnswer = false;
  /** A second add with the same transactionId: refused, or answered with the first. */
  duplicates: "409" | "first" = "409";
  /** Where the next page of a list is said to be. */
  nextAt: string | null = null;
  delayMs = 0;
  fault: ((r: { method: string; path: string }) => { status: number; code: string } | "lost" | null) | null = null;
  beforeWrite: (() => void) | null = null;
  private boxes: Mailbox[] = [];
  private codes = new Map<string, { box: Mailbox; challenge: string; redirect: string; scope: string }>();
  private server = createServer((q, r) => void this.handle(q, r).catch((e) => { console.log("mock outlook", e); r.destroy(); }));
  constructor(readonly client: { id: string; secret: string }) {}
  async start() {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop() { this.server.closeAllConnections(); this.server.close(); }
  mailbox(address: string, has = true) { const b = new Mailbox(address, has); this.boxes.push(b); return b; }
  consent(url: string, box: Mailbox, scope?: string) {
    const q = new URL(url).searchParams, code = `M.${randomUUID()}`;
    this.codes.set(code, { box, challenge: q.get("code_challenge")!, redirect: q.get("redirect_uri")!, scope: scope ?? q.get("scope")!.replace("offline_access ", "") });
    return code;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString(), url = new URL(req.url!, this.origin), path = url.pathname;
    const entry: Seen = { method: req.method!, path, query: url.searchParams, form: new URLSearchParams(path === "/token" ? raw : ""), prefer: String(req.headers.prefer ?? ""), ifMatch: req.headers["if-match"], body: raw, status: 0 };
    this.seen.push(entry);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const fault = this.fault?.({ method: req.method!, path }) ?? null;
    const a = fault && fault !== "lost" ? error(fault.status, fault.code) : path === "/token" ? this.token(entry.form) : this.graph(req, url, raw, entry);
    entry.status = a.status;
    if (fault === "lost") { res.destroy(); return; }
    res.writeHead(a.status, { "content-type": "application/json" }); res.end(a.body === undefined ? undefined : JSON.stringify(a.body));
  }

  private token(f: URLSearchParams): Answer {
    const no = (status: number, e: string) => ({ status, body: { error: e, error_description: `AADSTS secret-detail ${f.get("refresh_token") ?? ""}` } });
    if (f.get("client_id") !== this.client.id || f.get("client_secret") !== this.client.secret) return no(401, "invalid_client");
    let box: Mailbox | undefined, scope = "https://graph.microsoft.com/Calendars.ReadWrite";
    if (f.get("grant_type") === "authorization_code") {
      const c = this.codes.get(f.get("code") ?? ""); this.codes.delete(f.get("code") ?? "");
      if (!c || c.challenge !== createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url") || c.redirect !== f.get("redirect_uri")) return no(400, "invalid_grant");
      box = c.box; scope = c.scope;
    } else {
      box = this.boxes.find((b) => b.refresh.delete(f.get("refresh_token") ?? "")); // stricter than the real one: the old token stops at once
      if (!box) return no(400, "invalid_grant");
    }
    const access = `EwB-${randomUUID()}`, refresh = `M.C5-${randomUUID()}`;
    box.access.add(access); box.refresh.add(refresh);
    return { status: 200, body: { access_token: access, refresh_token: refresh, expires_in: 3600, scope, token_type: "Bearer" } };
  }

  private graph(req: IncomingMessage, url: URL, raw: string, entry: Seen): Answer {
    const box = this.boxes.find((b) => b.access.has(req.headers.authorization?.replace("Bearer ", "") ?? ""));
    if (!box) return error(401, "InvalidAuthenticationToken");
    if (!box.hasMailbox) return error(404, "MailboxNotEnabledForRESTAPI");
    if (!entry.prefer.includes('IdType="ImmutableId"') || !entry.prefer.includes('outlook.timezone="UTC"')) return error(400, "TestWantsPrefer");
    const path = url.pathname.replace("/v1.0/me", ""), q = url.searchParams;
    const show = (e: OutlookEvent) => Object.fromEntries(Object.entries(e).filter(([k]) => k === "@odata.etag" || (q.get("$select")?.split(",").includes(k) ?? true) && k !== "singleValueExtendedProperties" && k !== "where"));
    const list = (all: OutlookEvent[]): Answer => {
      const from = Number(q.get("$skip") ?? 0), size = Math.min(this.pageSize, Number(q.get("$top") ?? 10)), next = new URL(url);
      next.searchParams.set("$skip", String(from + size));
      return { status: 200, body: { value: all.slice(from, from + size).map(show), ...(from + size < all.length ? { "@odata.nextLink": this.nextAt ?? next.toString() } : {}) } };
    };
    if (path === "/calendar") return { status: 200, body: { id: box.calendarId, name: "Calendar", owner: { name: "Owner", address: box.address } } };
    if (path === "/calendar/calendarView") {
      const from = new Date(q.get("startDateTime")!).getTime(), to = new Date(q.get("endDateTime")!).getTime();
      return list(box.live().filter((e) => e.type !== "seriesMaster" && z(e.end) > from && z(e.start) < to));
    }
    if (path === "/events" && req.method === "GET") {
      const m = q.get("$filter")?.match(/^singleValueExtendedProperties\/Any\(ep: ep\/id eq '([^']+)' and (?:ep\/value eq '([^']+)'|startswith\(ep\/value,'([^']+)'\))\)$/);
      if (!m) return error(400, "ErrorInvalidUrlQueryFilter");
      return list(box.live().filter((e) => e.singleValueExtendedProperties?.some((p) => p.id === m[1] && (m[2] ? p.value === m[2] : p.value.startsWith(m[3])))));
    }
    if (path === "/calendar/events" && req.method === "POST") {
      const b = JSON.parse(raw) as OutlookEvent;
      const twin = [...box.events.values()].find((e) => e.transactionId === b.transactionId);
      if (twin) return this.duplicates === "409" ? error(409, "ErrorDuplicateTransactionId") : { status: 201, body: show(twin) };
      return { status: 201, body: show(box.add(new Date(z(b.start)), new Date(z(b.end)), { ...b })) };
    }
    const e = box.events.get(decodeURIComponent(path.replace("/events/", "")));
    if (!e || (e.where === "deleted" && !this.deletedAnswer)) return error(404, "ErrorItemNotFound");
    if (req.method === "GET") {
      const ex = q.get("$expand")?.match(/\$filter=id eq '([^']+)'/)?.[1];
      return { status: 200, body: { ...show(e), ...(ex ? { singleValueExtendedProperties: e.singleValueExtendedProperties?.filter((p) => p.id === ex) } : {}) } };
    }
    this.beforeWrite?.();
    if (req.method === "DELETE") { box.edit(e.id, { where: "deleted" }); return { status: 204 }; }
    if (e.where === "deleted") return error(404, "ErrorItemNotFound");
    if (entry.ifMatch && entry.ifMatch !== e["@odata.etag"]) return error(412, "ErrorIrresolvableConflict");
    box.edit(e.id, JSON.parse(raw));
    return { status: 200, body: show(e) };
  }
}
type Answer = { status: number; body?: unknown };
const error = (status: number, code: string): Answer => ({ status, body: { error: { code, message: "Something that quotes the request" } } });
