import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { refuseUnlessOperator } from "@/server/auth/owner";
import { db, tenants } from "@/server/db";
import { speak, speaker, voiceUp } from "@/server/voice/voices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Proxy to the speech services, in the voice the business chose.
 *
 * Kept behind the app so the browser needs no knowledge of the TTS host, and
 * so a failure degrades to the browser's own speech synthesis rather than
 * silence.
 */
const chosenBy = async (slug: unknown) => typeof slug === "string" && slug
  ? (await db.query.tenants.findFirst({ where: eq(tenants.slug, slug), columns: { settings: true } }))?.settings ?? null : null;

export async function POST(req: Request) {
  const refused = await refuseUnlessOperator();
  if (refused) return refused;
  const { text, tenant, speed, exaggeration } = (await req.json().catch(() => ({}))) as {
    text?: string; tenant?: string; speed?: number; exaggeration?: number;
  };
  // Chatterbox's emotion dial, from the plan. Other engines ignore it.
  const feeling = typeof exaggeration === "number" && Number.isFinite(exaggeration)
    ? Math.min(2, Math.max(0.25, exaggeration)) : undefined;
  // From the delivery plan: slower on times and prices, quicker on fillers.
  // Clamped, and omitted when absent so the engine uses its default (and the
  // pre-rendered openers stay cache hits).
  const pace = typeof speed === "number" && Number.isFinite(speed) ? Math.min(1.3, Math.max(0.6, speed)) : undefined;
  if (!text?.trim()) return new Response("text required", { status: 400 });

  try {
    const res = await speak(await chosenBy(tenant), text, { speed: pace, exaggeration: feeling, stream: true, signal: req.signal });
    if (!res.ok) return new Response("tts failed", { status: 502 });
    // Passed on as it arrives, so it can start playing before the sentence is finished.
    return new Response(res.body, {
      headers: { "content-type": "audio/wav", "cache-control": "no-store", "x-generation-ms": res.headers.get("x-generation-ms") ?? "" },
    });
  } catch {
    // Service down: the client falls back to speechSynthesis.
    return new Response("tts unavailable", { status: 503 });
  }
}

export async function GET(req: Request) {
  const refused = await refuseUnlessOperator();
  if (refused) return refused;
  const chosen = await chosenBy(new URL(req.url).searchParams.get("tenant")), up = await voiceUp(chosen);
  return up ? NextResponse.json({ ok: true, ...up, engine: speaker(chosen).engine })
    : NextResponse.json({ ok: false, reason: "tts service not running" }, { status: 503 });
}
