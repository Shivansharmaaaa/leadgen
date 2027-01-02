import { and, desc, eq } from "drizzle-orm";
import { db, calls, conversations, messages } from "@/server/db";
import { handleInbound } from "@/server/core/ingest";
import { tenantForNumber, verifyTwilioSignature } from "@/server/channels/twilio";
import { resolveContact } from "@/server/core/identity";
import { openCrisis } from "@/server/core/crisis";
import { crisisReply } from "@/server/core/guardrails";
import { AGENT_HUNG_UP, openingLine, phoneStreamUrl, SAY_AGAIN, streamToken } from "@/server/voice/phone/link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Amazon Polly NEURAL voices, not the standard ones. The standard voices are
 * the flat concatenative engine most IVR systems use and are instantly
 * recognisable as a robot; the neural voices carry prosody and are the
 * difference between "this is a bot" and "this might be a person".
 *
 * Danielle and Ruth are the most natural US English voices Polly offers.
 */
const VOICE = process.env.TWILIO_VOICE ?? "Polly.Danielle-Neural";

/**
 * Light SSML so delivery lands like speech rather than a read-aloud.
 *
 * Two things do most of the work: a beat after the greeting so the caller is
 * not talked over, and a slight rate reduction, because TTS reads numbers and
 * addresses faster than a person can absorb them.
 */
function speak(text: string): string {
  const withPauses = escapeXml(text)
    // A short beat after sentence ends, the way people breathe.
    .replace(/([.!?])\s+/g, '$1<break time="350ms"/> ')
    // Longer beat before a question, which reads as thinking.
    .replace(/,\s+/g, ',<break time="150ms"/> ');
  return `<prosody rate="96%">${withPauses}</prosody>`;
}

/**
 * Live inbound phone call, answered by the agent.
 *
 * When the phone server is up (scripts/phone-server.ts), the call is handed to
 * it as a media stream, which answers in under a second.
 *
 * Otherwise TwiML <Gather input="speech">: Twilio performs the speech-to-text
 * and posts the transcript here, we run the normal agent turn, and reply with
 * <Say>. Round-trip lands around 2-3s, but it needs no media-streaming
 * infrastructure and works with any phone. It also picks up a call whose
 * stream broke off part-way.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const params = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;

  // Twilio signs the public URL it called. Behind a tunnel, trust the
  // forwarded host so the signature base string matches.
  const forwardedHost = req.headers.get("x-forwarded-host");
  const url = forwardedHost
    ? `https://${forwardedHost}${new URL(req.url).pathname}`
    : req.url;

  if (!verifyTwilioSignature(req.headers.get("x-twilio-signature"), url, params)) {
    return new Response("invalid signature", { status: 403 });
  }

  const from = params.From ?? "";
  const to = params.To ?? "";
  const callSid = params.CallSid ?? "";
  const speech = (params.SpeechResult ?? "").trim();

  const tenant = await tenantForNumber(to);
  if (!tenant) return twiml(`<Say>Sorry, this number is not configured.</Say><Hangup/>`);

  const businessName = tenant.settings?.businessName ?? tenant.name;

  // ── First leg: greet, disclose, start listening ──────────────────────────
  if (!speech) {
    const contact = await resolveContact(tenant.id, { channel: "voice", externalId: from });

    const [started] = await db.insert(calls).values({
      tenantId: tenant.id,
      contactId: contact.id,
      direction: "inbound",
      providerCallId: callSid,
      fromNumber: from,
      toNumber: to,
      answeredByAi: true,
    }).onConflictDoNothing().returning({ id: calls.id });

    // Already answered once: its stream has ended and Twilio is asking what next.
    if (!started) return afterStream(tenant, callSid);

    const streamUrl = await phoneStreamUrl();
    if (streamUrl) {
      const claim = { callSid, tenantId: tenant.id, from };
      const parameters = Object.entries({ token: streamToken(claim), tenantId: tenant.id, from })
        .map(([name, value]) => `<Parameter name="${name}" value="${escapeXml(value)}"/>`).join("");
      return twiml(`
        <Connect><Stream url="${escapeXml(streamUrl)}">${parameters}</Stream></Connect>
        <Redirect method="POST">/api/webhooks/twilio/voice</Redirect>
      `);
    }

    return greet(openingLine(tenant));
  }

  // ── Subsequent legs: run a real agent turn on the transcript ─────────────
  const result = await handleInbound({
    tenantId: tenant.id,
    channel: "voice",
    externalId: `${callSid}_${params.SequenceNumber ?? Date.now()}`,
    externalThreadId: callSid,
    from: { channel: "voice", externalId: from },
    body: speech,
    meta: { callSid },
  });

  const outcome = result.outcome;

  // They may hurt themselves: never hang up on them.
  if (outcome?.crisis && outcome.reply) return converse(outcome.reply, businessName);

  // Escalation or a held reply both mean: stop talking, get a human. So does
  // no outcome at all: a person has this thread, and the AI is out of it.
  if (!(outcome || result.duplicate) || outcome?.escalated || (outcome?.holdReason && !outcome.reply)) {
    // An escalation carries a fixed reply (on a gas leak, what to do right
    // now); speak it rather than a generic goodbye.
    const goodbye = outcome?.escalated && outcome.reply
      ? outcome.reply
      : "Let me get a team member on this for you. Someone will call you right back.";
    return twiml(`
      <Say voice="${VOICE}">${speak(goodbye)}</Say>
      <Hangup/>
    `);
  }

  const reply = outcome?.reply ?? SAY_AGAIN;

  return converse(reply, businessName);
}

/** Speak, then listen for the caller's first words. */
function greet(greeting: string) {
  return twiml(`
    <Say voice="${VOICE}">${speak(greeting)}</Say>
    <Gather input="speech" speechTimeout="auto" language="en-US"
            action="/api/webhooks/twilio/voice" method="POST">
      <Pause length="3"/>
    </Gather>
    <Say voice="${VOICE}">${speak("Sorry, I didn't catch that. Give us a call back and we'll get you sorted.")}</Say>
    <Hangup/>
  `);
}

/** Speak, then listen for the next turn. */
function converse(reply: string, businessName: string) {
  return twiml(`
    <Say voice="${VOICE}">${speak(reply)}</Say>
    <Gather input="speech" speechTimeout="auto" language="en-US"
            action="/api/webhooks/twilio/voice" method="POST">
      <Pause length="3"/>
    </Gather>
    <Say voice="${VOICE}">${speak(`Thanks for calling ${businessName}. Take care.`)}</Say>
    <Hangup/>
  `);
}

/**
 * The media stream ended. Either the agent finished the call, or the phone
 * server failed mid-call and the caller is still there: carry on here from the
 * last thing the agent wrote, which may never have been spoken.
 */
async function afterStream(tenant: NonNullable<Awaited<ReturnType<typeof tenantForNumber>>>, callSid: string) {
  const call = await db.query.calls.findFirst({ where: eq(calls.providerCallId, callSid) });
  if (call?.outcome === AGENT_HUNG_UP) return twiml(`<Hangup/>`);

  const conversation = await db.query.conversations.findFirst({
    where: and(
      eq(conversations.tenantId, tenant.id), eq(conversations.channel, "voice"),
      eq(conversations.externalThreadId, callSid),
    ),
  });
  if (!conversation) return greet(openingLine(tenant));

  const last = await db.query.messages.findFirst({
    where: eq(messages.conversationId, conversation.id), orderBy: desc(messages.createdAt),
  });
  const reply = last?.direction === "outbound" ? last.body : SAY_AGAIN;
  // Escalated: on a gas leak this is what to do right now.
  const crisis = reply === crisisReply(tenant.country) || Boolean(await openCrisis(conversation.id, tenant.country));
  if (conversation.aiPaused && !crisis) return twiml(`<Say voice="${VOICE}">${speak(reply)}</Say><Hangup/>`);
  return converse(reply, tenant.settings?.businessName ?? tenant.name);
}

/** Twilio also probes with GET when you click "Test" in the console. */
export async function GET() {
  return twiml(`<Say>Leadgen voice webhook is live.</Say><Hangup/>`);
}

function twiml(body: string) {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, {
    headers: { "content-type": "text/xml; charset=utf-8" },
  });
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
