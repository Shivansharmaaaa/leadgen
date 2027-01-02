import { eq } from "drizzle-orm";
import { db, tenants } from "@/server/db";
import { prepareTurn } from "@/server/voice/turn";
import { refuseUnlessOperator } from "@/server/auth/viewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streaming voice turn over Server-Sent Events.
 *
 * The browser speaks each sentence the moment it arrives rather than waiting
 * for the full reply, so perceived latency becomes time-to-first-sentence.
 */
export async function POST(req: Request) {
  const refused = await refuseUnlessOperator();
  if (refused) return refused;
  const body = (await req.json().catch(() => ({}))) as {
    sessionId?: string; text?: string; tenant?: string; speculative?: boolean;
    alternatives?: string[]; discard?: string;
    /** Start a call the agent places: it speaks first, as a sales follow-up. */
    outbound?: { name?: string; interest?: string };
  };
  const speculative = Boolean(body.speculative);
  // Other hearings of the same utterance when the two recognisers disagreed.
  // Capped and length-limited: this is caller-controlled text going to a model.
  const alternatives = (Array.isArray(body.alternatives) ? body.alternatives : [])
    .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
    .slice(0, 2)
    .map((a) => a.trim().slice(0, 300));

  const text = (body.text ?? "").trim();
  if (!text && !body.outbound) return new Response("text is required", { status: 400 });

  const tenant = await db.query.tenants.findFirst({
    where: eq(tenants.slug, body.tenant ?? "northside-hvac"),
  });
  if (!tenant) return new Response("unknown tenant — run npm run seed", { status: 404 });

  const sessionId = body.sessionId ?? `browser_${Date.now()}`;
  const callerId = `+1555${String(hash(sessionId)).padStart(7, "0").slice(0, 7)}`;

  const gone = new AbortController();
  const turn = await prepareTurn({
    tenant, callerId, threadId: sessionId, text, speculative, alternatives,
    discard: typeof body.discard === "string" ? body.discard : undefined,
    outbound: body.outbound,
    signal: gone.signal,
  });
  if (turn.fixed) return sse(turn.fixed);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of turn.events) {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            /* client went away mid-turn */
          }
        }
      } finally {
        try { controller.close(); } catch { /* already closed */ }
      }
    },
    async cancel() {
      await turn.cancel();
      gone.abort();
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
};

/** A turn decided without the model: every event at once. */
function sse(evs: unknown[]): Response {
  return new Response(evs.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: SSE_HEADERS });
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
