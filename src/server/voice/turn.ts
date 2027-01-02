import { and, desc, eq, gte } from "drizzle-orm";
import { db, tenants, messages as messagesTable, conversations, contacts, events } from "@/server/db";
import { detectConsentKeyword, optOutConfirmation } from "@/server/core/opt-out";
import { screenInbound } from "@/server/core/guardrails";
import { resolveContact, linkIdentifierToContact } from "@/server/core/identity";
import { extractIdentifiers, extractName } from "@/server/core/extract";
import { asksTheirName } from "@/server/core/for-whom";
import { extractMemories } from "@/server/memory/extract";
import { outboundOpener, outboundReason } from "@/server/agent/outbound";
import { isUrgent } from "@/server/agent/scheduling";
import { runVoiceTurn, type VoiceEvent } from "@/server/agent/voice-turn";
import { contactData, publish } from "@/server/features/webhooks";
import { personaFor, planDelivery, toChatterbox, type Delivery } from "./delivery";

/**
 * The plan plus Chatterbox's emotion dial (the voice the user picked, for a
 * GPU host). Kokoro ignores it; set TTS_URL to a Chatterbox server and it applies.
 */
const withEmotion = (d: Delivery) => ({ ...d, exaggeration: toChatterbox(d).exaggeration });

export type PlannedSentence = Extract<VoiceEvent, { type: "sentence" }> & { delivery: ReturnType<typeof withEmotion> };
export type TurnEvent =
  | Exclude<VoiceEvent, { type: "sentence" }>
  | PlannedSentence
  | { type: "inbound"; id: string };

export type PreparedTurn = {
  conversationId: string;
  /** The stored caller message; null on a call the agent opens, or a guess that was declined. */
  inboundId: string | null;
  /** Decided by rule, without the model: every event at once, and `events` is not run. */
  fixed: TurnEvent[] | null;
  events: AsyncIterable<TurnEvent>;
  /** Gate 1 fires on these words: stopping the turn early would skip the staff alert. */
  escalates: boolean;
  /** The client abandoned the turn. */
  cancel: () => Promise<void>;
};

/**
 * One spoken turn, shared by the browser (api/voice/stream) and the phone
 * line (voice/phone): everything from the caller's words to planned sentences.
 * The awaited part stores the message; the model only runs as `events` is read.
 */
export async function prepareTurn(opts: {
  tenant: typeof tenants.$inferSelect;
  /** The caller's number. */
  callerId: string;
  /** One call: the browser's session id, or Twilio's CallSid. */
  threadId: string;
  text: string;
  speculative?: boolean;
  alternatives?: string[];
  discard?: string;
  outbound?: { name?: string; interest?: string };
  signal?: AbortSignal;
}): Promise<PreparedTurn> {
  // More than anyone says in a breath: some of the rules below slow down sharply on very long text.
  const text = opts.text.slice(0, 2_000);
  const { tenant, callerId, threadId, speculative = false, alternatives = [] } = opts;
  const persona = personaFor(tenant.settings, tenant.country);
  /** A fixed reply as sentence events, each with its delivery plan. */
  const planned = (reply: string, heard: string) =>
    reply.split(/(?<=[.!?])\s+/).map((sentence, i) => ({
      type: "sentence" as const, text: sentence, msSinceStart: 0,
      delivery: withEmotion(planDelivery(sentence, { heard, index: i }, persona)),
    }));

  const contact = await resolveContact(tenant.id, { channel: "voice", externalId: callerId });

  // Same deterministic harvesting the main pipeline does.
  const found = extractIdentifiers(text, tenant.country);
  for (const phone of found.phones) await linkIdentifierToContact(tenant.id, contact.id, "phone", phone);
  for (const email of found.emails) await linkIdentifierToContact(tenant.id, contact.id, "email", email);
  let conversation = await db.query.conversations.findFirst({
    where: and(
      eq(conversations.tenantId, tenant.id),
      eq(conversations.channel, "voice"),
      eq(conversations.externalThreadId, threadId),
    ),
  });
  if (!conversation) {
    [conversation] = await db.insert(conversations).values({
      tenantId: tenant.id, contactId: contact.id,
      channel: "voice", externalThreadId: threadId,
    }).returning();
  }

  // Saved before the turn, so book_appointment (which needs a name) is
  // offered on the very turn the caller gives it. Never replaces a different
  // name, only extends one ("Sam" -> "Sam Carter"). The agent's last line lets
  // a bare "Grace Fontaine." count, but only as the answer to a name question.
  const lastAgentLine = (await db.query.messages.findFirst({
    columns: { body: true },
    where: and(eq(messagesTable.conversationId, conversation.id), eq(messagesTable.direction, "outbound")),
    orderBy: desc(messagesTable.createdAt),
  }))?.body;
  // "What's your dog's name?" "Biscuit.": not the caller.
  const name = extractName(text, { lastAgentLine: lastAgentLine && asksTheirName(lastAgentLine) ? null : lastAgentLine });
  if (name && (!contact.displayName || (name.startsWith(contact.displayName) && name !== contact.displayName))) {
    await db.update(contacts).set({ displayName: name }).where(eq(contacts.id, contact.id));
  }

  const conversationId = conversation.id;
  const fixed = (evs: TurnEvent[], inboundId: string | null = null): PreparedTurn => ({
    conversationId, inboundId, fixed: evs, events: nothing(), escalates: false, cancel: async () => {},
  });

  /**
   * A call the agent places. Framed as a follow-up to someone who asked to be
   * contacted (a website enquiry), which is the lawful shape of an outbound AI
   * call; it says it is an AI in the first sentence. The opener is fixed text,
   * so it plays instantly, and its meta tells every later turn what this call
   * is for (runVoiceTurn reads it).
   */
  if (opts.outbound) {
    const name = String(opts.outbound.name ?? "").replace(/[^A-Za-z' -]/g, "").trim().slice(0, 40) || null;
    const interest = outboundReason(tenant.settings ?? {}, opts.outbound.interest);
    // Placing a call means having their number, so the booking tool (which
    // needs a name and a phone) is available from the start.
    const known = {
      ...(name && !contact.displayName ? { displayName: name } : {}),
      ...(!contact.primaryPhone ? { primaryPhone: callerId } : {}),
    };
    // Drizzle throws on an empty update: a call placed with no name given.
    if (Object.keys(known).length) await db.update(contacts).set(known).where(eq(contacts.id, contact.id));
    const opener = outboundOpener(tenant.settings ?? {}, tenant.name, { name, interest });
    await db.insert(messagesTable).values({
      tenantId: tenant.id, conversationId: conversation.id,
      direction: "outbound", channel: "voice", authorType: "ai", body: opener, status: "sent",
      meta: { outboundCall: { name, interest } },
    });
    return fixed([
      ...planned(opener, ""),
      { type: "done", fullText: opener, latencyMs: 0, firstWordMs: 0, provider: "rule", model: "outbound-opener" },
    ]);
  }

  // A guess the client abandoned after it had already been answered: the
  // guess and its reply go, or the model sees itself answering one turn
  // twice (a session at 10:57 stored two different replies to "hello can
  // you talk to me"). Only a recent message in this same conversation.
  const discard = opts.discard && /^[0-9a-f-]{36}$/i.test(opts.discard) ? opts.discard : null;
  if (discard) {
    const old = await db.query.messages.findFirst({
      where: and(eq(messagesTable.id, discard), eq(messagesTable.conversationId, conversation.id)),
    });
    if (old && old.direction === "inbound" && Date.now() - old.createdAt.getTime() < 120_000) {
      await db.delete(messagesTable).where(and(
        eq(messagesTable.conversationId, conversation.id),
        gte(messagesTable.createdAt, old.createdAt),
      ));
    }
  }

  const [inbound] = await db.insert(messagesTable).values({
    tenantId: tenant.id, conversationId: conversation.id,
    direction: "inbound", channel: "voice", authorType: "contact", body: text,
    meta: {
      ...(speculative ? { speculative: true } : {}),
      ...(alternatives.length ? { alternatives } : {}),
    },
  }).returning();

  // Opting out is decided by rule before the agent runs, as handleInbound
  // does for the other routes: a chatty reply to "don't call me again" is
  // what a TCPA claim quotes. A guess is never acted on: "don't call me"
  // may end "…, text me instead", which is a preference, not an opt-out. The
  // client sends the confirmed turn instead.
  const consent = detectConsentKeyword(text, "voice");
  if (consent?.kind === "opt_out") {
    if (speculative) {
      await db.delete(messagesTable).where(eq(messagesTable.id, inbound.id));
      return fixed([{ type: "declined", reason: "an opt-out is never acted on from a guess" }]);
    }
    await db.update(contacts).set({ doNotContact: true }).where(eq(contacts.id, contact.id));
    await db.insert(events).values({
      tenantId: tenant.id, type: "opt_out", conversationId: conversation.id, contactId: contact.id,
      payload: { keyword: consent.keyword, channel: "voice", messageId: inbound.id },
    });
    // The client's CRM has to stop too, or it contacts them from there.
    await publish(tenant.id, "contact.opted_out", {
      channel: "voice", keyword: consent.keyword, contact: await contactData(contact.id),
    });
    const confirmation = optOutConfirmation(tenant.settings?.businessName ?? tenant.name, "voice");
    await db.insert(messagesTable).values({
      tenantId: tenant.id, conversationId: conversation.id,
      direction: "outbound", channel: "voice", authorType: "system", body: confirmation,
    });
    return fixed([
      ...planned(confirmation, text),
      { type: "done", fullText: confirmation, latencyMs: 0, firstWordMs: 0, provider: "rule", model: "opt-out" },
    ], inbound.id);
  }

  const now = new Date();
  await Promise.all([
    extractMemories({
      tenantId: tenant.id, contactId: contact.id, text,
      conversationId, messageId: inbound.id,
    }),
    // What handleInbound records for the other channels. Not for a guess.
    ...(speculative ? [] : [
      db.update(conversations).set({ lastMessageAt: now }).where(eq(conversations.id, conversationId)),
      db.insert(events).values({
        tenantId: tenant.id, type: "message_received", conversationId, contactId: contact.id,
        payload: { channel: "voice", length: text.length },
      }),
    ]),
  ]);

  let completed = false;
  const verdict = screenInbound(text, tenant.settings ?? {});

  async function* run(): AsyncGenerator<TurnEvent> {
    // Lets the client name this turn later, if it turns out to be a guess
    // it has to discard.
    yield { type: "inbound", id: inbound.id };
    try {
      // How each sentence is spoken: pace, pauses, style (voice/delivery.ts).
      // Planned here, where the turn's context is known, so the page only
      // has to apply it.
      let index = 0;
      let booked = false;
      const safety = Boolean(verdict.safety);
      const urgent = isUrgent(text);
      for await (const ev of runVoiceTurn({ conversationId, inboundMessageId: inbound.id, speculative, signal: opts.signal })) {
        if (ev.type === "tool" && ev.name === "book_appointment" && ev.ok) booked = true;
        if (ev.type === "sentence") {
          yield { ...ev, delivery: withEmotion(planDelivery(ev.text, { heard: text, index: index++, safety, booked, urgent }, persona)) };
          continue;
        }
        yield ev;
      }
      completed = true;
      // The guess held: it is an ordinary turn now.
      if (speculative) {
        await db.update(messagesTable)
          .set({ meta: alternatives.length ? { alternatives } : {} })
          .where(eq(messagesTable.id, inbound.id));
      }
    } catch (err) {
      yield { type: "error", message: err instanceof Error ? err.message : String(err) };
    }
  }

  return {
    conversationId, inboundId: inbound.id, fixed: null, events: run(), escalates: verdict.escalate,
    /**
     * The client aborted — speech recognition settled on something other than
     * the guess. Remove the misheard utterance so it never becomes history
     * the next turn reasons from.
     */
    async cancel() {
      if (completed || !speculative) return;
      await db.delete(messagesTable).where(eq(messagesTable.id, inbound.id));
    },
  };
}

async function* nothing(): AsyncGenerator<TurnEvent> {}

/**
 * The caller cut a reply off: history keeps what they heard, not what was
 * written, or the next turn relies on a sentence nobody heard. A reply that
 * made a booking keeps its full text, so the model knows the booking exists.
 */
export async function recordInterrupted(opts: {
  tenantId: string; conversationId: string; inboundId: string; heard: string; booked: boolean;
}): Promise<void> {
  const inbound = await db.query.messages.findFirst({ where: eq(messagesTable.id, opts.inboundId) });
  if (!inbound) return;
  const reply = await db.query.messages.findFirst({
    where: and(
      eq(messagesTable.conversationId, opts.conversationId), eq(messagesTable.direction, "outbound"),
      gte(messagesTable.createdAt, inbound.createdAt),
    ),
    orderBy: desc(messagesTable.createdAt),
  });
  if (reply) {
    await db.update(messagesTable).set({
      ...(opts.booked ? {} : { body: opts.heard }),
      meta: { ...reply.meta, interrupted: true, ...(opts.booked ? { heard: opts.heard } : { unheard: reply.body }) },
    }).where(eq(messagesTable.id, reply.id));
    return;
  }
  await db.insert(messagesTable).values({
    tenantId: opts.tenantId, conversationId: opts.conversationId,
    direction: "outbound", channel: "voice", authorType: "ai", body: opts.heard, status: "sent",
    meta: { interrupted: true },
  });
}
