import { refreshByCustomer } from "@/server/features/billing";
import { stripeConfig, StripeError, verifyStripeSignature } from "@/server/integrations/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stripe telling us something changed. The event is only a nudge: its customer
 * is looked up again at Stripe, so a repeat or a late one does no harm. A
 * failure answers 500, and Stripe sends it again for up to three days.
 */
export async function POST(req: Request) {
  const cfg = stripeConfig();
  if (!cfg) return new Response("billing is not set up", { status: 503 });
  if (Number(req.headers.get("content-length") ?? 0) > 1_000_000) return new Response("too large", { status: 413 });
  const raw = await req.text();
  if (!verifyStripeSignature(raw, req.headers.get("stripe-signature"), cfg.webhookSecret)) return new Response("invalid signature", { status: 400 });

  let event: { type?: unknown; livemode?: unknown; data?: { object?: { customer?: unknown } } } | null;
  try { event = JSON.parse(raw); } catch { return new Response("invalid JSON", { status: 400 }); }
  const customer = event?.data?.object?.customer;
  const about = /^(?:checkout\.session|customer\.subscription|invoice)\./.test(String(event?.type));
  if (!about || event?.livemode !== cfg.live || typeof customer !== "string") return new Response("ignored");
  try {
    await refreshByCustomer(customer);
    return new Response("ok");
  } catch (e) {
    if (!(e instanceof StripeError)) throw e;
    return new Response("try again", { status: 500 });
  }
}
