import { and, count, eq, gt, sum } from "drizzle-orm";
import { billing, calls, conversations, db, locations, tenants } from "@/server/db";
import {
  createCheckout, createCustomer, createPortal, expireCheckout, getPrice, listSubscriptions, openCheckouts, stripeConfig, StripeError,
  type Currency, type Price, type StripeConfig, type Subscription,
} from "@/server/integrations/stripe";

/**
 * FEATURE 18 — paying for Leadgen: one monthly price for each location.
 *
 * Stripe is the truth. Nothing is worked out from an event or from the page
 * the owner came back to; each only makes us ask Stripe again, so events that
 * arrive late, twice or out of order can't leave a wrong answer.
 *
 * A failed payment shows a notice and nothing else. Cutting off a business's
 * phone over an expired card loses its customers, so that is a person's call.
 */

export type Billing = typeof billing.$inferSelect;
type Tenant = typeof tenants.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Answer = { ok: true; url: string } | { ok: false; error: string };

/** Being paid for, or meant to be. Starting another on top would charge twice. */
const LIVE = new Set(["active", "trialing", "past_due", "unpaid", "paused"]);
export const isLive = (b: Pick<Billing, "status"> | null) => LIVE.has(b?.status ?? "");

/** One at a time per business: two tabs, two owners or an event can't overtake each other. */
async function lockRow(tx: Tx, tenantId: string, live: boolean): Promise<Billing> {
  await tx.insert(billing).values({ tenantId, live }).onConflictDoNothing();
  const [row] = await tx.select().from(billing).where(eq(billing.tenantId, tenantId)).for("update");
  if (row.live === live) return row;
  // The key went from test to live, or back. Nothing from the other mode exists here.
  const [fresh] = await tx.update(billing).set({
    live, customerId: null, subscriptionId: null, status: null, quantity: null, unitAmount: null, currency: null, periodEnd: null, endsAt: null, liveSubscriptions: 0, checkedAt: null,
  }).where(eq(billing.tenantId, tenantId)).returning();
  return fresh;
}

const at = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000) : null);

function summarise(subs: Subscription[]) {
  const newest = [...subs].sort((a, b) => b.created - a.created);
  const live = newest.filter((s) => LIVE.has(s.status)), s = live[0] ?? newest[0];
  const item = s?.items.data[0];
  // cancel_at is how newer subscriptions say it; the flag is the older way.
  const ends = s && LIVE.has(s.status) ? s.cancel_at ?? (s.cancel_at_period_end ? item?.current_period_end : null) : null;
  return {
    subscriptionId: s?.id ?? null, status: s?.status ?? null, quantity: item?.quantity ?? null, unitAmount: item?.price.unit_amount ?? null,
    currency: item?.price.currency.toUpperCase() ?? null, periodEnd: at(item?.current_period_end), endsAt: at(ends), liveSubscriptions: live.length, checkedAt: new Date(),
  };
}

async function refreshIn(tx: Tx, cfg: StripeConfig, row: Billing): Promise<{ row: Billing; before: number }> {
  if (!row.customerId) return { row, before: 0 };
  const subs = await listSubscriptions(cfg, row.customerId);
  const [saved] = await tx.update(billing).set(summarise(subs)).where(eq(billing.tenantId, row.tenantId)).returning();
  return { row: saved, before: subs.length };
}

/** Ask Stripe how things stand, and keep the answer. */
export async function refreshBilling(tenantId: string): Promise<Billing | null> {
  const cfg = stripeConfig();
  if (!cfg) return null;
  return db.transaction(async (tx) => (await refreshIn(tx, cfg, await lockRow(tx, tenantId, cfg.live))).row);
}

/** From the webhook. An event for a customer that isn't ours is not an error. */
export async function refreshByCustomer(customerId: string): Promise<boolean> {
  const row = await db.query.billing.findFirst({ where: eq(billing.customerId, customerId) });
  if (row) await refreshBilling(row.tenantId);
  return Boolean(row);
}

const CHANGED = "The price or the free trial has changed since you opened this page. Load it again to see the new one.";
const SORRY = "Stripe can't be reached right now. Nothing was charged. Try again in a minute.";
const say = (e: unknown): Answer => {
  if (!(e instanceof StripeError)) throw e;
  console.error("[billing]", e.code);
  return { ok: false, error: e.status === 0 || e.status === 429 || e.status >= 500 ? SORRY : "Stripe refused this. Nothing was charged. Tell your contact at Leadgen." };
};

const currencyOf = (t: Pick<Tenant, "settings">): Currency => t.settings?.currency ?? "USD";

/** The price on offer to this business, checked to be what the page will say it is. */
async function offer(cfg: StripeConfig, tenant: Tenant): Promise<{ id: string; amount: number; currency: Currency } | null> {
  const currency = currencyOf(tenant), id = cfg.prices[currency];
  if (!id) return null;
  const p: Price = await getPrice(cfg, id);
  const monthly = p.recurring?.interval === "month" && p.recurring.interval_count === 1;
  if (!p.active || !monthly || !p.unit_amount || p.currency.toUpperCase() !== currency) throw new StripeError(400, "price_not_usable");
  return { id, amount: p.unit_amount, currency };
}

const locationCount = async (tx: Tx | typeof db, tenantId: string) =>
  Math.max(1, (await tx.select({ n: count() }).from(locations).where(eq(locations.tenantId, tenantId)))[0].n);

/**
 * Where to send an owner who wants to start paying. `seen` is what the page
 * told them: if the price, the number of locations or the free trial has changed
 * since, they are told instead of charged something else.
 */
export async function startSubscription(tenant: Tenant, seen: { amount: number; quantity: number; trialDays: number }): Promise<Answer> {
  const cfg = stripeConfig();
  if (!cfg) return { ok: false, error: "Payment isn't set up yet." };
  try {
    return await db.transaction(async (tx): Promise<Answer> => {
      let row = await lockRow(tx, tenant.id, cfg.live);
      const price = await offer(cfg, tenant), quantity = await locationCount(tx, tenant.id);
      if (!price) return { ok: false, error: "There is no price in your currency yet." };
      if (price.amount !== seen.amount || quantity !== seen.quantity) return { ok: false, error: CHANGED };
      if (!row.customerId) {
        const { id } = await createCustomer(cfg, tenant.id);
        [row] = await tx.update(billing).set({ customerId: id }).where(eq(billing.tenantId, tenant.id)).returning();
      }
      // In this order: once every open payment page is closed, no subscription can appear behind our back.
      for (const s of await openCheckouts(cfg, row.customerId!)) await expireCheckout(cfg, s.id);
      const now = await refreshIn(tx, cfg, row);
      if (isLive(now.row)) return { ok: true, url: await createPortal(cfg, row.customerId!) };
      // One free trial each, not one per cancellation.
      const trialDays = now.before ? 0 : cfg.trialDays;
      if (trialDays !== seen.trialDays) return { ok: false, error: CHANGED };
      return { ok: true, url: await createCheckout(cfg, { customer: row.customerId!, tenantId: tenant.id, price: price.id, quantity, trialDays }) };
    });
  } catch (e) {
    return say(e);
  }
}

/** Stripe's own page for the card, invoices and cancelling. */
export async function manageSubscription(tenantId: string): Promise<Answer> {
  const cfg = stripeConfig();
  const row = cfg && await db.query.billing.findFirst({ where: and(eq(billing.tenantId, tenantId), eq(billing.live, cfg.live)) });
  if (!cfg || !row?.customerId) return { ok: false, error: "There is nothing to manage yet." };
  try {
    return { ok: true, url: await createPortal(cfg, row.customerId) };
  } catch (e) {
    return say(e);
  }
}

/** For the dashboard: the last answer we had, without waiting for Stripe. Null when there is nothing to say. */
export async function paymentProblem(tenantId: string): Promise<boolean> {
  const cfg = stripeConfig();
  const row = cfg && await db.query.billing.findFirst({ where: and(eq(billing.tenantId, tenantId), eq(billing.live, cfg.live)) });
  return row?.status === "past_due" || row?.status === "unpaid";
}

export async function billingPage(tenant: Tenant, now = new Date()) {
  const cfg = stripeConfig(), since = new Date(now.getTime() - 30 * 86400_000);
  const [[talks], [phone], places] = await Promise.all([
    db.select({ n: count() }).from(conversations).where(and(eq(conversations.tenantId, tenant.id), gt(conversations.lastMessageAt, since))),
    db.select({ n: count(), seconds: sum(calls.durationSeconds) }).from(calls).where(and(eq(calls.tenantId, tenant.id), eq(calls.answeredByAi, true), gt(calls.createdAt, since))),
    locationCount(db, tenant.id),
  ]);
  const usage = { conversations: talks.n, calls: phone.n, minutes: Math.ceil(Number(phone.seconds ?? 0) / 60) };
  if (!cfg) return { state: "off" as const, usage };
  let row: Billing | null = null, price: Awaited<ReturnType<typeof offer>> = null, trouble = false;
  try {
    row = await refreshBilling(tenant.id);
    if (!isLive(row)) price = await offer(cfg, tenant);
  } catch (e) {
    if (!(e instanceof StripeError)) throw e;
    console.error("[billing]", e.code);
    trouble = true;
    row = await db.query.billing.findFirst({ where: and(eq(billing.tenantId, tenant.id), eq(billing.live, cfg.live)) }) ?? null;
  }
  return { state: "on" as const, usage, testMode: !cfg.live, trouble, row, price, places, trialDays: row?.subscriptionId ? 0 : cfg.trialDays };
}
