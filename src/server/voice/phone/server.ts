import { createServer, type Server } from "node:http";
import { eq } from "drizzle-orm";
import { WebSocketServer, type WebSocket } from "ws";
import { db, tenants } from "@/server/db";
import { PhoneCall } from "./call";
import { enginesUp } from "./engines";
import { wakeVoiceModel } from "@/server/voice/warm";
import { streamTokenValid, TOKEN_TTL_MS } from "./link";

/** Twilio's messages are well under 1 KB. */
const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_CALLS = 20;
/** Connections that have not proved they are a call. Counted apart, so they cannot use up the calls. */
const MAX_UNPROVEN = 20;
const PROVE_WITHIN_MS = 5_000;
/** Twilio sends audio 50 times a second; this long without any means the call is gone. */
const DEAD_AFTER_MS = 30_000;

/**
 * The websocket Twilio streams a phone call to. Separate from Next, whose
 * route handlers cannot hold a websocket. Public, so nothing a connection
 * says is used until its token checks out.
 */
export function createPhoneServer(): Server {
  const live = new Set<string>();
  const usedTokens = new Set<string>();
  let unproven = 0;

  const http = createServer(async (req, res) => {
    if (req.url !== "/health") { res.writeHead(404).end(); return; }
    // Not ok when full or when a speech service is down: the webhook then uses <Gather>.
    const ok = live.size < MAX_CALLS && Boolean(await enginesUp());
    res.writeHead(ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify({ ok }));
  });
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE_BYTES });
  // Repeats the http server's own errors, which the caller of listen() handles.
  wss.on("error", () => {});

  wss.on("connection", (ws) => {
    ws.on("error", () => ws.terminate());
    if (unproven >= MAX_UNPROVEN) { ws.close(1013); return; }
    unproven++;
    let proven = false;
    let call: PhoneCall | null = null;
    let callSid = "";
    let timer = setTimeout(() => ws.terminate(), PROVE_WITHIN_MS);
    const prove = () => { if (!proven) { proven = true; unproven--; } };

    ws.on("message", (data) => {
      const msg = parse(data);
      if (!msg) { ws.close(1008); return; }
      if (proven) timer.refresh();

      if (msg.event === "start" && !proven) {
        const claim = {
          callSid: text(msg.start?.callSid), tenantId: text(msg.start?.customParameters?.tenantId),
          from: text(msg.start?.customParameters?.from),
        };
        const token = text(msg.start?.customParameters?.token);
        // One stream per token: a copied one is no use, even within its minute.
        if (!streamTokenValid(token, claim) || usedTokens.has(token) || live.size >= MAX_CALLS) { ws.close(1008); return; }
        usedTokens.add(token);
        setTimeout(() => usedTokens.delete(token), TOKEN_TTL_MS).unref();
        prove();
        callSid = claim.callSid;
        live.add(callSid);
        clearTimeout(timer);
        timer = setTimeout(() => ws.terminate(), DEAD_AFTER_MS);
        begin(ws, claim, text(msg.start?.streamSid)).then(
          (c) => { call = c; if (ws.readyState !== ws.OPEN) c.onClose(); },
          (err) => { console.error(`[phone] ${callSid} could not start:`, err); ws.close(1011); },
        );
      } else if (!proven) {
        // Twilio's "connected" comes before "start"; anything else has no business here.
        if (msg.event !== "connected") ws.close(1008);
      } else if (msg.event === "media") {
        call?.onAudio(Buffer.from(text(msg.media?.payload), "base64"));
      } else if (msg.event === "mark") {
        call?.onMark(text(msg.mark?.name));
      } else if (msg.event === "stop") {
        ws.close();
      }
    });

    ws.on("close", () => {
      clearTimeout(timer);
      prove();
      live.delete(callSid);
      call?.onClose();
    });
  });

  return http;
}

async function begin(
  ws: WebSocket, claim: { callSid: string; tenantId: string; from: string }, streamSid: string,
): Promise<PhoneCall> {
  // Not waited for: the greeting plays meanwhile, and a call goes ahead without it.
  void wakeVoiceModel().catch((err) => console.error("[phone] the voice model did not wake:", err));
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, claim.tenantId) });
  if (!tenant) throw new Error("the tenant is gone");
  const engines = await enginesUp(tenant.settings);
  if (!engines) throw new Error("speech services are down");
  return new PhoneCall({
    tenant, callSid: claim.callSid, from: claim.from, streamSid, speed: engines.speed, voice: engines.voice,
    send: (message) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); },
    close: () => ws.close(1000),
  });
}

type TwilioMessage = {
  event?: unknown;
  start?: { callSid?: unknown; streamSid?: unknown; customParameters?: Record<string, unknown> };
  media?: { payload?: unknown };
  mark?: { name?: unknown };
};

function parse(data: unknown): TwilioMessage | null {
  try {
    const value: unknown = JSON.parse(String(data));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
