import { demoTurn } from "@/server/features/demo-kit";
import { allow } from "@/server/features/webchat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Messages per IP per hour, across all demos. Counted first, so guessing links is limited too. */
const PER_IP = 40;

/** POST /api/try { token, sessionId, text }, from a prospect's private demo page. */
export async function POST(req: Request) {
  const answer = (data: object, status: number) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  if (!allow(`try:${ip}`, PER_IP)) return answer({ error: "That's a lot of questions from your connection. Please try again in an hour." }, 429);

  const body = await req.json().catch(() => null);
  const r = await demoTurn(body ?? {});
  return r.ok ? answer({ reply: r.reply?.body ?? null, note: r.note }, 200) : answer({ error: r.error }, r.status);
}
