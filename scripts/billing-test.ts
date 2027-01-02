import { eq, like } from "drizzle-orm";
import { POST as webhook } from "@/app/api/webhooks/stripe/route";
import { billing, calls, db, locations, tenants, type TenantSettings } from "@/server/db";
import { billingPage, manageSubscription, paymentProblem, refreshBilling, startSubscription } from "@/server/features/billing";
import { pointAtTestStripe, stripeConfig, verifyStripeSignature } from "@/server/integrations/stripe";
import { MockStripe, stripeSign } from "./mock-stripe";
import { testSlug } from "./test-tenant";

/**
 * Paying for Leadgen, against a mock Stripe: nobody is charged twice or a
 * price they weren't shown, and what we say always matches Stripe.
 *
 *   npm run billing:test
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail && !ok ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}
const refused = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };
const env = process.env as Record<string, string | undefined>;
const KEY = "sk_test_mockmockmock", SECRET = "whsec_mock";

async function main() {
  const base = await testSlug("billing-test");
  const errors: string[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.join(" ")); };
  const stripe = await new MockStripe(KEY).start();
  const price = (id: string, currency: string, unit_amount: number | null, o = {}) =>
    (stripe.prices[id] = { id, active: true, currency, unit_amount, recurring: { interval: "month", interval_count: 1 }, ...o });
  price("price_usd", "usd", 19900); price("price_gbp", "gbp", 14950);
  let n = 0;
  const shop = async (settings: TenantSettings = {}, places = 1) => {
    const [t] = await db.insert(tenants).values({ name: "Billing Test", slug: `${base}-${++n}`, country: "US", settings }).returning();
    for (let i = 0; i < places; i++) await db.insert(locations).values({ tenantId: t.id, name: `L${i}`, timezone: "UTC", hours: [] });
    return t;
  };
  const row = (id: string) => db.query.billing.findFirst({ where: eq(billing.tenantId, id) });
  const usd = { amount: 19900, quantity: 1, trialDays: 0 };
  const start = async (t: typeof tenants.$inferSelect, seen = usd) => { const r = await startSubscription(t, seen); return r.ok ? r.url : `refused: ${r.error}`; };
  const notify = (body: object, sign = (raw: string) => stripeSign(raw, SECRET)) => {
    const raw = JSON.stringify({ type: "customer.subscription.updated", livemode: false, ...body });
    return webhook(new Request("http://app.local/api/webhooks/stripe", { method: "POST", body: raw, headers: { "stripe-signature": sign(raw) } }));
  };

  try {
    console.log("\nUntil it is set up");
    for (const k of Object.keys(env)) if (/^(STRIPE_|BILLING_)/.test(k)) delete env[k];
    env.APP_URL = "http://localhost:3100";
    const a = await shop();
    check("the page says so and nothing is asked of Stripe", (await billingPage(a)).state === "off" && !(await startSubscription(a, usd)).ok && (await notify({})).status === 503 && stripe.seen.length === 0);
    Object.assign(env, { STRIPE_SECRET_KEY: KEY, STRIPE_PRICE_USD: "price_usd", STRIPE_PRICE_GBP: "price_gbp" });
    check("without the webhook secret it stays off, or failed payments would go unseen", stripeConfig() === null);
    env.STRIPE_WEBHOOK_SECRET = SECRET;
    check("then it is on, in test mode", stripeConfig()?.live === false);
    check("only this machine can stand in for Stripe, and never in production", refused(() => pointAtTestStripe("https://evil.example")) &&
      (() => { const was = env.NODE_ENV; env.NODE_ENV = "production"; const r = refused(() => pointAtTestStripe(stripe.origin)); env.NODE_ENV = was; return r; })());
    pointAtTestStripe(stripe.origin);

    console.log("\nStarting");
    const first = await billingPage(a);
    check("the page shows the price Stripe has", first.state === "on" && first.price?.amount === 19900 && first.places === 1);
    const url = await start(a);
    const asked = stripe.seen.find((x) => x.path === "checkout/sessions" && x.method === "POST")!;
    check("they go to Stripe's page with that price, for one location", url.includes("/pay/") && asked.params.get("line_items[0][price]") === "price_usd" && asked.params.get("line_items[0][quantity]") === "1" && asked.params.get("mode") === "subscription");
    const second = await start(a);
    check("a second try closes the first page", stripe.pay(url) === false && stripe.pay(second) !== false);
    const portal = await start(a);
    check("once paid, starting again opens the page to manage it", portal.includes("/portal/") && stripe.subs.length === 1);
    check("and we know it is active, without waiting to be told", (await row(a.id))?.status === "active" && (await row(a.id))?.unitAmount === 19900);
    const b = await shop();
    stripe.delay = 20;
    const race = await Promise.all([start(b), start(b), start(b)]);
    stripe.delay = 0;
    check("three clicks at once leave one page that can be paid", race.filter((u) => stripe.pay(u)).length === 1 && stripe.customers.length === 2, `${stripe.customers.length} customers`);

    console.log("\nOnly what they were shown");
    const many = await shop({}, 3);
    check("three locations are three times the price", (await start(many, { ...usd, quantity: 3 })).includes("/pay/") && stripe.sessions.at(-1)?.quantity === 3);
    const was = stripe.sessions.length;
    check("a price or a count that has changed is refused", (await start(many)).includes("changed") && (await start(many, { amount: 100, quantity: 3, trialDays: 0 })).includes("changed") && (await start(many, { amount: NaN, quantity: 3, trialDays: 0 })).includes("changed"));
    check("so is a free trial that has gone", (await start(many, { amount: 19900, quantity: 3, trialDays: 14 })).includes("changed") && stripe.sessions.length === was);
    const uk = await shop({ currency: "GBP" }), ca = await shop({ currency: "CAD" });
    check("pounds in the UK", (await start(uk, { ...usd, amount: 14950 })).includes("/pay/") && stripe.sessions.at(-1)?.price === "price_gbp");
    check("no price in their currency is said, not guessed", (await start(ca)).includes("no price") && (await billingPage(ca)).state === "on");
    const odd = await shop();
    for (const [what, bad] of Object.entries({ yearly: { recurring: { interval: "year", interval_count: 1 } }, "every three months": { recurring: { interval: "month", interval_count: 3 } }, archived: { active: false }, "in another currency": { currency: "cad" }, tiered: { unit_amount: null }, "one-off": { recurring: null } })) {
      price("price_usd", "usd", 19900, bad);
      check(`a price that is ${what} is refused`, (await start(odd)).startsWith("refused"));
    }
    price("price_usd", "usd", 19900);

    console.log("\nFree trial");
    env.BILLING_TRIAL_DAYS = "14";
    const tr = await shop(), trial = { ...usd, trialDays: 14 };
    const t1 = stripe.pay(await start(tr, trial)); if (!t1) throw new Error("no trial");
    check("it starts as a trial", stripe.sessions.at(-1)?.trial === 14 && (await refreshBilling(tr.id))?.status === "trialing");
    t1.status = "canceled"; await refreshBilling(tr.id);
    const back = await billingPage(tr);
    check("coming back doesn't get a second one", back.state === "on" && back.trialDays === 0 && (await start(tr, trial)).includes("changed") && (await start(tr)).includes("/pay/") && stripe.sessions.at(-1)?.trial === 0);
    delete env.BILLING_TRIAL_DAYS;

    console.log("\nWhat Stripe tells us");
    const sub = stripe.subs[0], about = { data: { object: { customer: sub.customer } } };
    sub.status = "past_due";
    check("a failed payment reaches the owner", (await notify({ type: "invoice.payment_failed", ...about })).status === 200 && (await paymentProblem(a.id)) && !(await paymentProblem(b.id)));
    sub.status = "active";
    await notify({ type: "invoice.paid", ...about });
    check("and goes when it is paid", !(await paymentProblem(a.id)));
    await Promise.all([notify({ type: "customer.subscription.deleted", data: { object: { customer: sub.customer, status: "canceled" } } }), notify(about), notify(about)]);
    check("an old or repeated event can't undo the truth", (await row(a.id))?.status === "active");
    sub.cancel_at = sub.items.data[0].current_period_end; await notify(about);
    const one = (await row(a.id))?.endsAt?.getTime();
    sub.cancel_at = null; sub.cancel_at_period_end = true; await notify(about);
    const two = (await row(a.id))?.endsAt?.getTime();
    sub.cancel_at_period_end = false; await notify(about);
    check("cancelled at the end of the month, said either way, and undone", one === sub.items.data[0].current_period_end * 1000 && one === two && (await row(a.id))?.endsAt === null);
    const calls0 = stripe.seen.length;
    const bad = await Promise.all([notify(about, () => "t=1,v1=00"), notify(about, (r) => stripeSign(r, "whsec_other")), notify(about, (r) => stripeSign(r, SECRET, Math.floor(Date.now() / 1000) - 400)), notify(about, () => "")]);
    check("a forged, old or unsigned event is refused", bad.every((r) => r.status === 400) && stripe.seen.length === calls0);
    const signed = stripeSign("{}", SECRET);
    check("either secret works while one is being changed", verifyStripeSignature("{}", `${signed.split(",")[0]},v1=${"0".repeat(64)},${signed.split(",")[1]}`, SECRET) && !verifyStripeSignature("{ }", signed, SECRET));
    check("live events, other customers and other news are ignored", (await notify({ livemode: true, ...about })).status === 200 && (await notify({ data: { object: { customer: "cus_other" } } })).status === 200 && (await notify({ type: "charge.refunded", ...about })).status === 200 && stripe.seen.length === calls0);
    stripe.trouble = [500];
    check("if we can't check, Stripe is asked to send it again", (await notify(about)).status === 500);
    stripe.subscribe(sub.customer, "active", 1, stripe.prices.price_usd);
    await notify(about);
    check("paying twice is noticed", (await row(a.id))?.liveSubscriptions === 2);

    console.log("\nWhen Stripe is down");
    const c = await shop();
    stripe.trouble = [503];
    const down = await start(c);
    check("they are told nothing was charged", down.includes("Nothing was charged") && !down.includes("secret detail"));
    const people = stripe.customers.length;
    // The price answers, then the customer is made but the answer is lost.
    stripe.trouble = [undefined as never, 0];
    check("a lost answer is not a second customer", (await start(c)).startsWith("refused") && (await start(c)).includes("/pay/") && stripe.customers.length === people + 1, `${stripe.customers.length - people}`);
    stripe.trouble = [500];
    const page = await billingPage(a);
    check("the page still shows the last answer, and says it may be old", page.state === "on" && page.trouble && page.row?.status === "active");
    check("no key, customer or Stripe text is logged", errors.length > 0 && errors.every((e) => /^\[billing\] \w+$/.test(e)), errors.join());

    console.log("\nFrom test to live");
    env.STRIPE_SECRET_KEY = KEY.replace("test", "live");
    check("a test subscription doesn't count as paid", !(await manageSubscription(a.id)).ok && !(await paymentProblem(a.id)));
    const liveStripe = await new MockStripe(env.STRIPE_SECRET_KEY).start();
    liveStripe.prices = stripe.prices; pointAtTestStripe(liveStripe.origin);
    check("they start afresh", (await start(a)).includes("/pay/") && (await row(a.id))?.live === true && (await row(a.id))?.subscriptionId === null);
    liveStripe.stop(); env.STRIPE_SECRET_KEY = KEY; pointAtTestStripe(stripe.origin);

    console.log("\nUse");
    const u = await shop();
    await db.insert(calls).values([[61, true, 0], [60, true, 0], [500, false, 0], [500, true, 40]].map(([s, ai, days], i) => ({
      tenantId: u.id, direction: "inbound" as const, providerCallId: `${base}-${i}`, fromNumber: "+1", toNumber: "+1", durationSeconds: s as number, answeredByAi: ai as boolean, createdAt: new Date(Date.now() - (days as number) * 86400_000) })));
    const use = (await billingPage(u)).usage;
    check("calls the assistant answered in the last 30 days", use.calls === 2 && use.minutes === 3, JSON.stringify(use));
  } finally {
    console.error = realError;
    pointAtTestStripe(null);
    stripe.stop();
    await db.delete(tenants).where(like(tenants.slug, `${base}-%`));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.log(e); process.exit(1); });
