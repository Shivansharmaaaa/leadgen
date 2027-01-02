import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stripe's API, and nothing about tenants or the database. Cards are only
 * ever typed on Stripe's own pages. Errors carry a short code, never Stripe's
 * text, which can quote a request.
 */

/** Pinned, so a newer default on the account can't change what comes back. */
const VERSION = "2026-12-16.endive";
const TIMEOUT_MS = 8_000;
const REAL = "https://api.stripe.com";
let origin = REAL;

/** Tests only, and only this machine: no setting can send the key anywhere but Stripe. */
export function pointAtTestStripe(to: string | null): void {
  if (to === null) { origin = REAL; return; }
  if (process.env.NODE_ENV === "production") throw new Error("the test Stripe server is not available in production");
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(to)) throw new Error("the test Stripe server must be on 127.0.0.1");
  origin = to;
}

export const CURRENCIES = ["USD", "CAD", "GBP"] as const;
export type Currency = (typeof CURRENCIES)[number];
export type StripeConfig = { key: string; live: boolean; appUrl: string; webhookSecret: string; prices: Partial<Record<Currency, string>>; trialDays: number };

/** Null until everything is set. A missing webhook secret counts: without it, failed payments would go unnoticed. */
export function stripeConfig(): StripeConfig | null {
  const env = (name: string) => process.env[name]?.trim() ?? "";
  const key = env("STRIPE_SECRET_KEY"), webhookSecret = env("STRIPE_WEBHOOK_SECRET"), appUrl = env("APP_URL").replace(/\/$/, "");
  const mode = key.match(/^(?:sk|rk)_(live|test)_\w{8,}$/)?.[1];
  const prices = Object.fromEntries(CURRENCIES.flatMap((c) => (/^price_\w+$/.test(env(`STRIPE_PRICE_${c}`)) ? [[c, env(`STRIPE_PRICE_${c}`)]] : [])));
  if (!mode || !webhookSecret.startsWith("whsec_") || !URL.canParse(appUrl) || !Object.keys(prices).length) return null;
  const trial = Number(env("BILLING_TRIAL_DAYS") || 0);
  return { key, live: mode === "live", appUrl, webhookSecret, prices, trialDays: Number.isInteger(trial) && trial > 0 && trial <= 365 ? trial : 0 };
}

export class StripeError extends Error {
  constructor(readonly status: number, readonly code: string) { super(`stripe: ${code}`); }
}

type Params = Record<string, string | number | undefined>;

async function call<T>(cfg: StripeConfig, method: "GET" | "POST", path: string, params: Params = {}, idempotencyKey?: string): Promise<T> {
  const body = new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]]))).toString();
  let res: Response, json: unknown;
  try {
    res = await fetch(`${origin}/v1/${path}${method === "GET" && body ? `?${body}` : ""}`, {
      method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${cfg.key}`, "stripe-version": VERSION,
        ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: method === "POST" ? body : undefined,
    });
    json = await res.json();
  } catch (e) {
    throw new StripeError(0, (e as Error)?.name === "TimeoutError" ? "timeout" : "unreachable");
  }
  if (!res.ok) {
    const code = (json as { error?: { code?: unknown } } | null)?.error?.code;
    throw new StripeError(res.status, typeof code === "string" && /^\w{1,60}$/.test(code) ? code : `http_${res.status}`);
  }
  return json as T;
}

type List<T> = { data: T[]; has_more: boolean };
export type Price = { id: string; active: boolean; currency: string; unit_amount: number | null; recurring: { interval: string; interval_count: number } | null };
export type Subscription = {
  id: string; status: string; created: number; cancel_at_period_end: boolean; cancel_at: number | null;
  items: { data: { quantity?: number; current_period_end: number; price: Price }[] };
};

/** The same business twice gets the same customer, even if the first answer was lost. So: only what never changes. */
export const createCustomer = (cfg: StripeConfig, tenantId: string) =>
  call<{ id: string }>(cfg, "POST", "customers", { "metadata[tenant_id]": tenantId }, `leadgen-customer-${tenantId}`);

export const getPrice = (cfg: StripeConfig, id: string) => call<Price>(cfg, "GET", `prices/${id}`);

/** Ended ones included, newest first. */
export const listSubscriptions = async (cfg: StripeConfig, customer: string) =>
  (await call<List<Subscription>>(cfg, "GET", "subscriptions", { customer, status: "all", limit: 100 })).data;

export const openCheckouts = async (cfg: StripeConfig, customer: string) =>
  (await call<List<{ id: string }>>(cfg, "GET", "checkout/sessions", { customer, status: "open", limit: 100 })).data;
export const expireCheckout = (cfg: StripeConfig, id: string) => call<unknown>(cfg, "POST", `checkout/sessions/${id}/expire`);

/** Only Stripe's own answer, and only https, is ever somewhere we send an owner. */
function safeUrl(url: unknown): string {
  if (typeof url !== "string" || !(url.startsWith("https://") || (origin !== REAL && url.startsWith(`${origin}/`)))) throw new StripeError(0, "no_url");
  return url;
}

export async function createCheckout(cfg: StripeConfig, o: { customer: string; tenantId: string; price: string; quantity: number; trialDays: number }): Promise<string> {
  return safeUrl((await call<{ url: unknown }>(cfg, "POST", "checkout/sessions", {
    mode: "subscription", customer: o.customer, client_reference_id: o.tenantId,
    "line_items[0][price]": o.price, "line_items[0][quantity]": o.quantity,
    "subscription_data[metadata][tenant_id]": o.tenantId,
    "subscription_data[trial_period_days]": o.trialDays || undefined,
    success_url: `${cfg.appUrl}/billing?from=checkout`, cancel_url: `${cfg.appUrl}/billing`,
  })).url);
}

export const createPortal = async (cfg: StripeConfig, customer: string) =>
  safeUrl((await call<{ url: unknown }>(cfg, "POST", "billing_portal/sessions", { customer, return_url: `${cfg.appUrl}/billing` })).url);

/** `t=<seconds>,v1=<hex>`, signing "<t>.<raw body>". Several v1 while a secret is being changed. */
export function verifyStripeSignature(raw: string, header: string | null, secret: string, now = Date.now()): boolean {
  const parts = (header ?? "").split(",").map((p) => p.trim().split("=") as [string, string | undefined]);
  const t = parts.find(([k]) => k === "t")?.[1] ?? "";
  if (!/^\d{1,12}$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const want = createHmac("sha256", secret).update(`${t}.${raw}`).digest();
  return parts.some(([k, v]) => k === "v1" && /^[0-9a-f]{64}$/.test(v ?? "") && timingSafeEqual(Buffer.from(v!, "hex"), want));
}
