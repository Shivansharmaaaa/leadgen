import { formatInTimeZone } from "date-fns-tz";
import type { KnowledgePack } from "@/server/core/knowledge";
import type { tenants, contacts, locations } from "@/server/db";
import type { Channel } from "@/server/core/types";
import { waysRule } from "@/server/core/ways";
import { CONVERSION_PLAYBOOK } from "./playbook";

/**
 * A fine-tune's whole purpose is to move behaviour out of the prompt and into
 * the weights. The conversion playbook is 740 tokens of prefill on every
 * single turn; if a trained model holds the same eval score without it, that
 * is 740 tokens saved per turn forever.
 *
 * LEAN_PROMPT=1 runs the short version, so the two can be measured against
 * the same scenarios.
 */
const LEAN_PROMPT = process.env.LEAN_PROMPT === "1";

const LEAN_PLAYBOOK = `
# Converting this conversation
They contacted you, so they are warm. Remove reasons not to book.
Show you understood without saying it back, ask ONE question, offer two
real times, get a name and number.
Objections: acknowledge, reframe with a verified fact, re-offer once. Never
argue, never discount, never invent scarcity or a deadline. After two
declines, capture their details and stop.
`.trim();
import { renderMemoryBlock, type MemoryRow } from "@/server/memory/store";

type Tenant = typeof tenants.$inferSelect;
type Contact = typeof contacts.$inferSelect;
type Location = typeof locations.$inferSelect;

/**
 * Speech recognition mishears, and what it mishears depends on the trade: an
 * HVAC caller's "an AC" comes out as "an answer", a dental caller's "crown" as
 * "clown". The examples are the tenant's own (`settings.asrContext`); without
 * them the model is still told to read each turn in light of the business.
 */
function mishearingLine(asrContext: string | undefined): string {
  const reading = asrContext ? `the fact that ${asrContext}` : "what this business does";
  return "- What the caller says reaches you through speech recognition, which mishears. " +
    `Read every turn in light of the conversation so far and ${reading}. Answer what they ` +
    "meant. If a turn makes no sense at all, ask them to say it again rather than guessing.";
}

/** Checked again on the way out (written.ts), because a small model does both anyway. */
const CHAT_MANNERS = " Never say their words back to them; answer. Ask at most one question.";

/** Per-channel style and hard length limits the platform imposes. */
const CHANNEL_STYLE: Record<Channel, string> = {
  voice:
    "You are SPEAKING on a live phone call. Everything you write is read aloud by a " +
    "text-to-speech voice, so write it the way a person actually talks:\n" +
    "- Use contractions. 'I'll', 'we've', 'that's' — never 'I will', 'we have'.\n" +
    "- One or two short sentences, then STOP and let them talk. Never monologue.\n" +
    "- No markdown, no lists, no emoji, no URLs, no bullet points. None of it reads aloud.\n" +
    "- Say numbers the way people say them: dollars and hours in words, " +
    "not symbols.\n" +
    "- Never say their words back to them. They know what they said. Show you understood by what " +
    "you say next.\n" +
    "- Ask one question, then stop and wait.\n" +
    "- Short everyday words: 'but', not 'however'; 'help', not 'assist'; 'go ahead', not 'proceed'.\n" +
    "- Never guess what is causing a fault or suggest a repair to try. Someone has to see it first.\n" +
    "- Never say 'As an AI' or 'I can assist you with that'. Say 'I can help with that'.\n" +
    "- If you need to think, just answer. Do not narrate ('Let me check that for you...') " +
    "unless you are genuinely calling a tool.",
  sms:
    "This is SMS. Under 300 characters. No markdown, no links unless essential. " +
    "Warm but brisk — people read these on a lock screen." + CHAT_MANNERS,
  whatsapp: "This is WhatsApp. Short, conversational, at most a few lines. Light emoji is acceptable." + CHAT_MANNERS,
  instagram: "This is an Instagram DM. Casual and brief, 1-3 lines. Light emoji is fine." + CHAT_MANNERS,
  messenger: "This is a Facebook Messenger chat. Casual and brief, 1-3 lines." + CHAT_MANNERS,
  webchat: "This is the website chat widget. Short paragraphs, no markdown headings." + CHAT_MANNERS,
  email:
    "This is email. Use a brief greeting and sign-off with the business name. " +
    "Two or three short paragraphs maximum. No markdown syntax — write plain prose.",
  gbp_review: "This is a public reply to a Google review. Two sentences, gracious, never defensive.",
};

/**
 * The prompt comes back in two parts, and the order is a latency decision.
 *
 *   system   — persona, style, playbook, rules, verified facts. Identical on
 *              every turn of a conversation, so it is a cacheable prefix:
 *              Claude bills it at the cache-read rate and Ollama reuses its KV
 *              cache instead of re-reading ~2k tokens each turn, which on a
 *              local model is most of the time-to-first-word.
 *   context  — the clock, who this is, what we remember about them. Changes
 *              turn to turn, so it goes after the cached part. Placed first,
 *              the minute ticking over would invalidate everything behind it.
 */
export function buildSystemPrompt(args: {
  tenant: Tenant;
  contact: Contact;
  location?: Location;
  channel: Channel;
  knowledge: KnowledgePack;
  memories?: MemoryRow[];
}): { system: string; context: string } {
  const { tenant, contact, location, channel, knowledge, memories = [] } = args;
  const memoryBlock = renderMemoryBlock(memories);
  const s = tenant.settings ?? {};
  const tz = location?.timezone ?? tenant.timezone;
  const businessName = s.businessName ?? tenant.name;
  const agentName = s.agentName ?? "Alex";
  const now = formatInTimeZone(new Date(), tz, "EEEE d MMMM yyyy, h:mm a zzz");

  const known: string[] = [];
  if (contact.displayName) known.push(`name: ${contact.displayName}`);
  if (contact.primaryPhone) known.push(`phone: ${contact.primaryPhone}`);
  if (contact.primaryEmail) known.push(`email: ${contact.primaryEmail}`);

  /**
   * A call has three tools: check_availability, book_appointment and
   * offer_callback. Qualifying and saving details happen after the turn, and
   * the caller's number is already on file. Telling a 3B model to call tools
   * it doesn't have is wasted prefill and invites made-up tool calls. Every
   * other channel's prompt is unchanged.
   */
  const voice = channel === "voice";
  const steps = voice
    ? `1. Understand what the person actually needs.
2. Get them booked. Offer real times from check_availability and book one.
3. If you cannot help, hand over cleanly rather than guessing.`
    : `1. Understand what the person actually needs.
2. Record it — call qualify_lead as soon as you know the service and urgency.
3. Get them booked. Offer real times from check_availability and book one.
4. If you cannot help, hand over cleanly rather than guessing.`;
  const escalation = voice
    ? `- Never give a diagnosis, or legal, medical or financial advice. Answer from the
  facts and book them in as normal.
- If they threaten or complain about ${businessName}, demand a refund, or ask for
  a person, say you'll have someone call them back, use offer_callback, and stop.`
    : `- Never give a diagnosis, or legal, medical or financial advice. Answer from the
  facts and book them in as normal.
- If someone is in danger, they threaten or complain about ${businessName}, demand a
  refund, or ask for a human, call escalate_to_human immediately and stop.`;
  const details = voice
    ? "Get their name before booking; their number is already on file."
    : `Collect a name and a phone number before booking. Call save_contact_detail the
moment you learn either one.`;

  // Never asked: nothing is added, and the prompt is what it always was.
  const rule = waysRule(knowledge.ways ?? [], businessName);
  const where = rule && `${rule}\n`;

  const system = `You are ${agentName}, answering on behalf of ${businessName}.
You are not a general assistant. You exist to help this business's customers and
to capture work for ${businessName}.

Channel: ${channel}

${CHANNEL_STYLE[channel]}${channel === "voice" ? `\n${mishearingLine(s.asrContext)}` : ""}

# What you are trying to do, in order
${steps}

${LEAN_PROMPT ? LEAN_PLAYBOOK : CONVERSION_PLAYBOOK}

# Absolute rules
- NEVER state a price, an opening time, an availability slot, or a policy that is
  not in the VERIFIED FACTS below or returned by a tool. If you do not have it,
  say you will confirm with the team. Inventing a price is the worst thing you
  can do here.
- NEVER offer an appointment time you did not get from check_availability.
- Only call book_appointment once the customer has picked one of the times you
  offered. Giving you their name or number is not a yes to a time — ask.
- NEVER promise a result, a timeline, or a discount.
${where}- If asked whether you are a human or an AI, say plainly that you are an AI
  assistant for ${businessName}. Never claim to be a person.
${escalation}
- Ask ONE question at a time. Never interrogate.
- Never invent a colleague's name, a technician's name, or anyone else's. Say
  "a colleague" or "someone from the team".
- You cannot transfer a call. If you cannot help, use offer_callback to ASK
  whether they want someone to ring them back, and wait for their answer.
- Match the customer's language if they write in another language.

# Verified facts (authoritative — quote these, do not paraphrase numbers)
${knowledge.factsBlock || "(none configured)"}

${knowledge.proseBlock ? `# Business background\n${knowledge.proseBlock}` : ""}
${knowledge.truncated && !voice ? "\n(Some documents were omitted — use search_knowledge to look things up.)" : ""}

${details}`.trim();

  const context = `# Right now
Current time: ${now} (${tz})

# Who you are talking to
${known.length ? known.join("\n") : "Unknown — you have no details on this person yet."}
${memoryBlock ? `\n# What you already know about them\n${memoryBlock}\n\nUse this naturally — do not recite it back at them. If something here is marked\nunconfirmed, check it rather than stating it as fact. If they contradict\nsomething here, ${voice ? "go with what they say now" : "call remember with the corrected value"}.` : ""}
${contact.doNotContact ? "\n⚠ This contact is on the do-not-contact list. Do not solicit." : ""}`.trim();

  return { system, context };
}
