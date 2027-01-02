import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** Enough of Stripe to be wrong in the ways that matter: one key, one mode, idempotency, sessions that expire or complete once. */
type Sub = { id: string; customer: string; status: string; created: number; cancel_at_period_end: boolean; cancel_at: number | null; items: { data: { quantity: number; current_period_end: number; price: Record<string, unknown> }[] } };
type Session = { id: string; customer: string; status: "open" | "complete" | "expired"; price: string; quantity: number; trial: number };

export class MockStripe {
  origin = "";
  seen: { method: string; path: string; params: URLSearchParams; key?: string }[] = [];
  customers: string[] = []; subs: Sub[] = []; sessions: Session[] = [];
  prices: Record<string, Record<string, unknown>> = {};
  /** Answer the next calls with these statuses; 0 drops the connection after doing the work. */
  trouble: number[] = [];
  delay = 0;
  private done = new Map<string, { body: string; answer: unknown }>();
  private server!: Server;
  private n = 0;
  constructor(readonly apiKey: string) {}

  async start() {
    this.server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c)).on("end", async () => {
        if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
        const url = new URL(req.url!, "http://x"), path = url.pathname.replace("/v1/", "");
        const params = req.method === "GET" ? url.searchParams : new URLSearchParams(raw), idem = req.headers["idempotency-key"] as string | undefined;
        this.seen.push({ method: req.method!, path, params, key: idem });
        const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
        const fail = (status: number, code: string) => send(status, { error: { code, message: "secret detail" } });
        if (req.headers.authorization !== `Bearer ${this.apiKey}` || !req.headers["stripe-version"]) return fail(401, "bad_key");
        const t = this.trouble.shift();
        if (t) return fail(t, "api_error");
        const old = idem && this.done.get(idem);
        if (old) return old.body === raw ? send(200, old.answer) : fail(400, "idempotency_key_in_use");
        const answer = this.answer(req.method!, path, params);
        if (idem && !("fail" in answer)) this.done.set(idem, { body: raw, answer });
        if (t === 0) return req.socket.destroy();
        return "fail" in answer ? fail(400, String(answer.fail)) : send(200, answer);
      });
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop() { this.server.closeAllConnections(); this.server.close(); }

  private answer(method: string, path: string, p: URLSearchParams): Record<string, unknown> {
    const list = (data: unknown[]) => ({ data, has_more: false });
    if (path === "customers") { const id = `cus_${++this.n}`; this.customers.push(id); return { id }; }
    if (path.startsWith("prices/")) return this.prices[path.slice(7)] ?? { fail: "resource_missing" };
    const customer = p.get("customer") ?? "";
    if (!path.endsWith("/expire") && !this.customers.includes(customer)) return { fail: "resource_missing" };
    if (path === "subscriptions") return list(this.subs.filter((s) => s.customer === customer && (p.get("status") === "all" || s.status !== "canceled")));
    if (path === "billing_portal/sessions") return { url: `${this.origin}/portal/${customer}` };
    if (path === "checkout/sessions" && method === "GET") return list(this.sessions.filter((s) => s.customer === customer && s.status === p.get("status")));
    if (path === "checkout/sessions") {
      const s: Session = { id: `cs_${++this.n}`, customer, status: "open", price: p.get("line_items[0][price]")!, quantity: Number(p.get("line_items[0][quantity]")), trial: Number(p.get("subscription_data[trial_period_days]") ?? 0) };
      this.sessions.push(s);
      return { id: s.id, url: `${this.origin}/pay/${s.id}` };
    }
    const s = this.sessions.find((x) => path === `checkout/sessions/${x.id}/expire`);
    if (!s || s.status !== "open") return { fail: "checkout_session_not_open" };
    s.status = "expired";
    return { id: s.id, url: null };
  }

  /** The owner pays on Stripe's page. False when that page is no longer open. */
  pay(url: string): Sub | false {
    const s = this.sessions.find((x) => url.endsWith(`/pay/${x.id}`));
    if (!s || s.status !== "open") return false;
    s.status = "complete";
    return this.subscribe(s.customer, s.trial ? "trialing" : "active", s.quantity, this.prices[s.price]);
  }
  subscribe(customer: string, status: string, quantity: number, price: Record<string, unknown>): Sub {
    const sub: Sub = { id: `sub_${++this.n}`, customer, status, created: 1_700_000_000 + this.n, cancel_at_period_end: false, cancel_at: null, items: { data: [{ quantity, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400, price }] } };
    this.subs.push(sub);
    return sub;
  }
}

export const stripeSign = (raw: string, secret: string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
