import { createHmac, timingSafeEqual } from "node:crypto";
import type { tenants } from "@/server/db";

/** What the Twilio webhook and the phone server have to agree on. */

/** Twilio opens the stream straight after the webhook answers. */
export const TOKEN_TTL_MS = 60_000;

/** calls.outcome once the agent ended the call itself, so the webhook hangs up rather than picking it back up. */
export const AGENT_HUNG_UP = "agent_hung_up";

/** Spoken when a turn produced nothing to say. */
export const SAY_AGAIN = "Sorry, I didn't quite get that. Could you say it another way?";

export type StreamClaim = { callSid: string; tenantId: string; from: string };

function sign(claim: StreamClaim, expires: number): string {
  const key = process.env.TWILIO_AUTH_TOKEN;
  if (!key) throw new Error("TWILIO_AUTH_TOKEN is not set");
  return createHmac("sha256", key)
    .update(JSON.stringify(["phone-stream", claim.callSid, claim.tenantId, claim.from, expires]))
    .digest("hex");
}

/**
 * The phone server's websocket is public, and Twilio does not sign what it
 * sends there. The webhook, whose signature is checked, vouches for the call.
 */
export function streamToken(claim: StreamClaim, now = Date.now()): string {
  const expires = now + TOKEN_TTL_MS;
  return `${expires}.${sign(claim, expires)}`;
}

export function streamTokenValid(token: string, claim: StreamClaim): boolean {
  const [expiresText, mac = ""] = token.split(".");
  const expires = Number(expiresText);
  if (!process.env.TWILIO_AUTH_TOKEN || !(expires > Date.now())) return false;
  const expected = Buffer.from(sign(claim, expires));
  const given = Buffer.from(mac);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The stream URL when the phone server can take a call right now, else null.
 * Asked through the public address, so a dead tunnel counts as down too.
 */
export async function phoneStreamUrl(): Promise<string | null> {
  const url = process.env.PHONE_STREAM_URL;
  if (!url?.startsWith("wss://")) return null;
  try {
    const res = await fetch(new URL("/health", url.replace(/^wss/, "https")), { signal: AbortSignal.timeout(1500) });
    return res.ok ? url : null;
  } catch {
    return null;
  }
}

/**
 * Disclosure is not optional (CA SB 1001, the EU AI Act), but it is phrased the
 * way a person would say it. No recording notice, because no audio is recorded:
 * recording calls needs one added here first.
 */
export function openingLine(tenant: typeof tenants.$inferSelect): string {
  const businessName = tenant.settings?.businessName ?? tenant.name;
  return `Hi, thanks for calling ${businessName}. You're through to an AI assistant. What can I help you with?`;
}
