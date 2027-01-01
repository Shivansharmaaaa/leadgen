import { demoTurn } from "@/server/features/demo-kit";
import { allow } from "@/server/features/webchat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Messages per IP per hour, across all demos. Counted first, so guessing links is limited too. */
const PER_IP = 40;
/** Room for the longest allowed question with every character escaped, and no more. */
const MAX_BODY_BYTES = 16_384;

/** POST /api/try { token, sessionId, text }, from a prospect's private demo page. */
export async function POST(req: Request) {
  const answer = (data: object, status: number) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  if (!allow(`try:${ip}`, PER_IP)) return answer({ error: "That's a lot of questions from your connection. Please try again in an hour." }, 429);

  try {
    const raw = await readCapped(req);
    if (raw === null) return answer({ error: "That message is too long." }, 413);
    const r = await demoTurn(parse(raw));
    return r.ok ? answer({ reply: r.reply?.body ?? null, note: r.note }, 200) : answer({ error: r.error }, r.status);
  } catch (err) {
    // The visitor is a prospect: they get a sentence, and the details stay in our log.
    console.error("demo chat failed:", err instanceof Error ? err.message : err);
    return answer({ error: "Something went wrong on our side. Please try again." }, 500);
  }
}

function parse(raw: string): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(raw);
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Stops reading at the limit: a declared length can be missing or wrong. */
async function readCapped(req: Request): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
}
