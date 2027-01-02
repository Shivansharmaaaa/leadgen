import type { Channel } from "@/server/core/types";
import { saysBack } from "./spoken";

/**
 * The same two faults as on calls, in texts and web chat: a small model says
 * the customer's words back before it answers, and asks several questions at
 * once. The prompt forbids both and it does them anyway.
 *
 * Only whole sentences are removed, and never all of them. Anything that
 * informs stays: unlike a caller, a reader can go back to a price that comes
 * after the question.
 */

/** Chat, where a reply costs the customer a moment. An email may ask two things at once. */
const CHAT = new Set<Channel>(["sms", "whatsapp", "instagram", "messenger", "webchat"]);

const ASKS = /\?["'”’)]*$/;
/** "Hi! How are you?", "What can I help with?": not the question worth keeping. */
const SMALL_TALK = /^(?:how are you|how's (?:it going|your day)|how (?:can|may) (?:i|we) help|what can (?:i|we) (?:help|do)|does that (?:make sense|sound (?:good|ok|okay|right)))\b/i;
/** The question that gets them booked. */
const BOOKS = /\b\d{1,2}(?::\d{2})?\s?[ap]\.?m\b|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\btomorrow\b|\bbook\b|\bcome (?:out|in)\b|\bwork(?:s)? for you\b|\bsuits? you\b/i;
/** Why we asked. It hangs in the air once the question is gone. */
const WHY_WE_ASK = /^(?:(?:i|we)(?:'ll| will)? need (?:it|this|that|these|those|them)\b|(?:this|that|it)(?:'ll| will)? helps?\b|so (?:i|we) can\b)/i;
const ENGLISH = /\b(?:the|your|you|is|are|it|to|and|that|this|we)\b/gi;

export function tidyWritten(reply: string, o: {
  channel: Channel;
  /** The customer's latest messages. */
  heard: string;
  /** We are writing first, about a form they filled in earlier: naming what they asked for is useful. */
  first?: boolean;
}): string {
  if (!CHAT.has(o.channel)) return reply;
  // Sentences at even places, the space or line break after each at odd ones.
  const parts = reply.split(/(?<=[.!?]["'”’)]*)(\s+)/);
  const sentences = parts.filter((_, i) => i % 2 === 0).map((s) => s.trim());
  const drop = new Set<number>();

  // The words that tell an echo from an answer are English ones.
  if (!o.first && (reply.match(ENGLISH) ?? []).length >= 2) {
    sentences.forEach((s, i) => { if (!ASKS.test(s) && saysBack(s, o.heard)) drop.add(i); });
  }

  const asked = sentences.flatMap((s, i) => (ASKS.test(s) ? [i] : []));
  if (asked.length > 1) {
    const real = asked.filter((i) => !SMALL_TALK.test(sentences[i]) && !saysBack(sentences[i], o.heard));
    const keep = real.find((i) => BOOKS.test(sentences[i])) ?? real[0] ?? asked[0];
    for (const i of asked) {
      // "Tuesday at 9? Or Wednesday?" is one question.
      if (i === keep || (/^or\b/i.test(sentences[i]) && i - 1 === keep)) continue;
      drop.add(i);
      if (WHY_WE_ASK.test(sentences[i + 1] ?? "")) drop.add(i + 1);
    }
  }

  if (!drop.size || drop.size === sentences.length) return reply;
  return parts.filter((_, i) => !drop.has(Math.floor(i / 2))).join("").replace(/\n{3,}/g, "\n\n").trim();
}
