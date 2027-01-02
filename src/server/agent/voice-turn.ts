import { formatInTimeZone } from "date-fns-tz";
import { and, desc, eq } from "drizzle-orm";
import { TIME_PICK } from "@/server/core/extract";
import {
  db, agentRuns, messages as messagesTable, conversations, contacts, tenants, leads, knowledgeFacts,
  type ToolCallRecord,
} from "@/server/db";
import { loadKnowledge } from "@/server/core/knowledge";
import {
  screenInbound, screenOutbound, disclosureReply, handoffReply, dangerReply, crisisLine, mentionsSuicide, softenIntensifiers,
} from "@/server/core/guardrails";
import { openCrisis } from "@/server/core/crisis";
import { recall } from "@/server/memory/store";
import { buildSystemPrompt } from "./prompt";
import { makeSpoken, onlyRealTimes } from "./spoken";
import { peopleFor } from "@/server/core/for-whom";
import { mainLocation } from "@/server/core/location";
import { staysPut } from "@/server/core/ways";
import { TOOL_DEFS, executeTool, availabilityChecked, type AgentContext } from "./tools";
import { getProvider, type LlmHistory, type ToolSpec } from "./providers";
import { qualifyFromTranscript } from "./post-turn";
import { screenScope, readNotOffered, isAiCaller, overBudget, MAX_AI_TURNS, readAgreement } from "@/server/core/scope";
import { resolveFastPath, cleanContinuation } from "./fast-path";
import { routeTurn } from "./router";
import { withoutDiagnosis, NO_GUESS, NO_DIY } from "./no-diagnosis";
import { outboundNote, type OutboundCall } from "./outbound";
import { stripStageDirections, SPOKEN_TIME, spokenTimes } from "@/server/voice/delivery";
import { isUrgent, slotOffered, schedulingInPlay as inPlay, namedDay, openSlotsNote, partOfDay } from "./scheduling";

/**
 * Low-latency agent turn for spoken channels.
 *
 * Differs from the general runtime in three ways, all aimed at time-to-first-
 * word rather than completeness:
 *
 *   1. Streams. The caller hears sentence one while sentence two is still
 *      being generated.
 *   2. Carries a reduced tool set. Eight tool schemas is ~1,000 tokens of
 *      prefill on every turn, and most of them cannot come up mid-call.
 *   3. Keeps less history. A phone conversation is short; thirty messages of
 *      context buys nothing and costs prefill time.
 */

/** Only the tools that can plausibly fire during a live call. */
/**
 * Only the tools whose RESULT the agent needs before it can speak.
 *
 * Measured: offering `qualify_lead` and `save_contact_detail` cost ~5s of
 * silence per turn on llama3.2:3b, because the model spends one whole
 * generation emitting tool calls and a second generating the reply — and it
 * called `save_contact_detail` twice for a caller who had given neither a name
 * nor a number. The caller hears none of this.
 *
 * Both are now handled off the critical path: identifiers are extracted
 * deterministically on the way in (`core/extract.ts`), and qualification runs
 * from the transcript after the turn (`post-turn.ts`).
 */
const VOICE_TOOL_NAMES = [
  "check_availability", "book_appointment", "offer_callback",
];

/**
 * Offer a tool only when it could actually succeed.
 *
 * A 3B model is loose about tool selection: on turn one, with no name, number
 * or chosen slot, it still reached for `book_appointment` — a call that can
 * only fail its own preconditions, after costing a full generation of silence.
 * Hiding a tool until its preconditions hold is cheaper and more reliable than
 * prompting the model not to use it.
 */
function toolsFor(args: {
  hasName: boolean;
  hasPhone: boolean;
  offeredSlot: boolean;
  schedulingInPlay: boolean;
  /** The caller's latest words pick a time: a day, a time, "the first one". */
  choseTime: boolean;
  /** False on a call the agent placed, unless the caller says it's a bad time. */
  callbackAllowed: boolean;
}): ToolSpec[] {
  const allowed = new Set<string>();
  // On a sales call it placed, the 3B model answered "yeah sure, I have a few
  // minutes" with a callback offer. A callback is for someone who is busy.
  if (args.callbackAllowed) allowed.add("offer_callback");
  // Offered only once the conversation is about WHEN. With it always on the
  // table, a 3B model answered "what AC options do you have" with appointment
  // times, because the question contained the word "available".
  if (args.schedulingInPlay) allowed.add("check_availability");
  // Booking needs someone to book, a time on the table, and the caller picking
  // one. "Okay fine, what times do you have?" was booked at 9 AM unasked.
  if (args.hasName && args.hasPhone && args.offeredSlot && args.choseTime) allowed.add("book_appointment");
  return VOICE_TOOLS.filter((t) => allowed.has(t.name));
}

export const VOICE_TOOLS: ToolSpec[] = TOOL_DEFS
  .filter((t) => VOICE_TOOL_NAMES.includes(t.name))
  .map((t) => ({
    name: t.name,
    description: t.description ?? "",
    inputSchema: t.input_schema as Record<string, unknown>,
  }));

const VOICE_HISTORY_LIMIT = 10;

/**
 * Map stored messages into the provider-neutral history shape.
 *
 * When the two recognisers disagreed about a caller's words, the alternative
 * hearing travels with the message. Deciding between "AC" and "answer" needs
 * exactly what the model has and the recogniser does not: the rest of the
 * conversation, and the fact that this is a heating-and-cooling line.
 */
function llmHistoryFrom(
  ordered: { direction: string; body: string; meta?: Record<string, unknown> | null }[],
): LlmHistory {
  const h: LlmHistory = ordered
    .filter((m) => m.body.trim().length > 0)
    .map((m) => {
      if (m.direction !== "inbound") return { role: "assistant", content: m.body } as const;
      const alts = Array.isArray(m.meta?.alternatives) ? (m.meta!.alternatives as string[]) : [];
      if (alts.length === 0) return { role: "user", content: m.body } as const;
      return {
        role: "user",
        content:
          `${m.body}\n\n[speech recognition was unsure — it may instead have been: ` +
          alts.map((a) => `"${a}"`).join(" or ") +
          `. Treat these as two hearings of ONE thing the caller said. Do not mention ` +
          `the uncertainty; answer whichever they most plausibly meant.]`,
      } as const;
    });
  if (h.length === 0) h.push({ role: "user", content: "(the caller is on the line)" });
  return h;
}
const MAX_TOOL_ITERATIONS = 3;

export type VoiceEvent =
  /** `opener`: a fast-path opener, pre-rendered by the TTS server at its default speed. */
  | { type: "sentence"; text: string; msSinceStart: number; opener?: boolean }
  | { type: "tool"; name: string; ok: boolean; ms: number }
  /** `crisis`: they may hurt themselves, so the line stays open. */
  | { type: "escalated"; reason: string; crisis?: boolean }
  | { type: "held"; reason: string }
  /** A speculative turn the server will not act on; the client runs the real one. */
  | { type: "declined"; reason: string }
  | { type: "done"; fullText: string; latencyMs: number; firstWordMs: number | null; provider: string; model: string }
  | { type: "error"; message: string };

/**
 * The agent telling the caller a time is booked: "you're booked for 9:30",
 * "we have a booking for Tuesday at 9:30 AM", "it's set for 8:30". Questions
 * ("shall I book 9:30?") are not claims.
 */
const SLOT_CLAIM = /\b(?:you're (?:all )?booked|you are booked|all set|you're down for|that's booked|booked (?:you|it) in|i've booked|i have booked|booking for|(?:it's|you're|that's) (?:set|confirmed) for|confirmed for)\b/i;
/** The caller asking outright to book: "yes book it", "go ahead and book that". */
const BOOK_REQUEST = /\b(?:book (?:it|me|that|this|the)|go ahead and book|please book|yes,? book)\b/i;

export function claimsBooking(text: string): boolean {
  return text
    .split(/(?<=[.!?])\s+/)
    .some((s) => !s.trim().endsWith("?") && (SLOT_CLAIM.test(s) || BOOKING_CLAIM.test(s)) && SPOKEN_TIME.test(s));
}

/** "I'll go ahead and book that for Monday": said as if done, and then not done. An offer ("… if you like", "shall I?") is not a promise. */
const BOOKING_PROMISE = /\b(?:i'?ll|i will|i'?m going to|let me|we'?ll) (?:just |now )?(?:go ahead and )?(?:book|schedule|reserve|(?:get|put) you (?:booked|scheduled|down|in))\b(?![^.?!]*\b(?:if|once|when|after|as soon as)\b)/i;
export const promisesBooking = (text: string): boolean =>
  text.split(/(?<=[.!?])\s+/).some((s) => !s.trim().endsWith("?") && BOOKING_PROMISE.test(s));

type Slot = { label: string; starts_at: string };
const WEEKDAY = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

const HOURS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const MINUTES: Record<string, string> = { thirty: "30", fifteen: "15", "forty-five": "45", "forty five": "45" };
const HOUR = `(?:${HOURS.join("|")}|\\d{1,2})`;
const hourOf = (h: string) => (HOURS.includes(h) ? HOURS.indexOf(h) + 1 : Number(h));
/** "three thirty PM", "half three", "3.30", "ten a m" as digits. Phone numbers are not times. */
const digits = (text: string) => text.toLowerCase().replace(/[’‘]/g, "'").replace(/\d(?:[\s().-]*\d){6,}/g, " ")
  .replace(/\b([ap])\.?\s?m\b\.?/g, "$1m").replace(/\b(?:noon|midday)\b/g, "12:00 pm")
  .replace(/(?<![$£€\d.])\b(\d{1,2})\.([0-5]\d)\b/g, "$1:$2")
  // "330" and "3 30", only where nothing but a time can follow: not "330 Elm Street".
  .replace(/(?<![$£€\d:.])\b(\d{1,2}) ?([03]0)(?= ?(?:am|pm|please|works|is (?:good|fine|great)|sounds)\b|\s*[.,!]?\s*$)/g, (m, h, min) => (Number(h) >= 1 && Number(h) <= 12 ? `${h}:${min}` : m))
  .replace(new RegExp(`\\bhalf (?:past )?(${HOUR})\\b(?!:)`, "g"), (_, h) => `${hourOf(h)}:30`)
  .replace(new RegExp(`\\b(${HOURS.join("|")})[ -](thirty|fifteen|forty[ -]five)\\b`, "g"), (_, h, m) => `${HOURS.indexOf(h) + 1}:${MINUTES[m]}`)
  .replace(new RegExp(`(?<!:)\\b(${HOUR})(?= (?:or|and) ${HOUR}(?::\\d{2})? ?(?:am|pm)\\b)`, "g"), (_, h) => `${hourOf(h)}:00`)
  .replace(new RegExp(`\\b(${HOURS.join("|")})(?= ?(?:o'?clock|am|pm|in the (?:morning|afternoon|evening))\\b)`, "g"), (_, h) => `${HOURS.indexOf(h) + 1}:00`)
  .replace(new RegExp(`\\bat (${HOUR})\\b(?!:| [a-z]+ (?:street|st|road|rd|avenue|ave|lane|drive|way|court|close)\\b)`, "g"), (_, h) => `at ${hourOf(h)}:00`).replace(/(?<!:)\b(\d{1,2})(?= ?(?:am|pm|o'?clock)\b)/g, "$1:00");

/** A day said as "today" or "tomorrow", as the weekday it is where the business is. */
const weekdays = (text: string, tz: string, now = new Date()) => text.replace(/\b(today|tonight|tomorrow)\b/gi, (word) => {
  const today = Number(formatInTimeZone(now, tz, "i")) - 1;
  return WEEKDAY_NAMES[(today + (/^tomorrow$/i.test(word) ? 1 : 0)) % 7];
});
const WEEKDAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/**
 * The open slots a text names, in the order it names them. `all` is false when
 * any time in it fits no slot, or could be two of them: "the first one" can't
 * be counted in an offer that was only half understood.
 */
function slotsIn(text: string, slots: Slot[]): { found: Slot[]; all: boolean } {
  const said = digits(text), found: Slot[] = [];
  let all = true;
  for (const m of said.matchAll(/\b(\d{1,2}):(\d{2})\b(?: ?(am|pm))?/g)) {
    const before = said.slice(0, m.index), after = said.slice(m.index + m[0].length).match(/^(?: in the \w+)?,? on (\w+day)\b/)?.[1];
    const day = after ?? [...before.matchAll(new RegExp(WEEKDAY, "gi"))].at(-1)?.[1] ?? said.slice(m.index).match(WEEKDAY)?.[1];
    const near = said.slice(Math.max(0, m.index - 14), m.index + m[0].length + 18);
    const half = m[3] ?? (/\bmorning\b/.test(near) ? "am" : /\b(?:afternoon|evening)\b/.test(near) ? "pm" : "");
    const fits = slots.filter((x) => { const l = x.label.toLowerCase(); return l.includes(` ${Number(m[1])}:${m[2]} ${half}`) && (!day || l.startsWith(day)); });
    if (fits.length !== 1) all = false;
    else if (!found.includes(fits[0])) found.push(fits[0]);
  }
  return { found, all };
}

/** All that a plain choice is made of, with the day or time itself. "Saturday won't work" and "it broke on Saturday" have other words. */
const CHOOSING = new Set(("yes yeah yep sure ok okay please thanks thank you perfect great good fine best better ideal lovely brilliant the a an that that's that'll that'd one slot on at in for me us i i'll i'd we we'll " +
  "let's go ahead take have do like prefer would will be is are can could make it suits suit sounds looks works work book and so um uh well then morning afternoon evening o'clock am pm first second other later").split(" "));
const choosing = (clause: string) => (digits(clause).replace(new RegExp(WEEKDAY, "gi"), " ").match(/[a-z']+/g) ?? []).every((w) => CHOOSING.has(w.replace(/^(?:one|day)?'s$/, "a")));
/** "Ten's good", "two, please", "I'll take four": an hour and nothing but choosing words. Not the "one" of "the first one". */
function loneHour(text: string): number | null {
  const words = text.toLowerCase().replace(/[’‘]/g, "'").replace(/\b(?:first|second|other|later|this|that|the|which) one\b/g, "first").match(/[a-z']+|\d+(?:[:.]\d+)?/g) ?? [];
  const hours = words.map((w) => w.replace(/'s$/, "")).filter((w) => HOURS.includes(w) || /^(?:[1-9]|1[0-2])$/.test(w));
  const rest = words.filter((w) => !hours.includes(w.replace(/'s$/, "")));
  return hours.length === 1 && rest.every((w) => !/\d/.test(w) && !/^(?:first|second|other|later)$/.test(w) && CHOOSING.has(w)) ? hourOf(hours[0]) : null;
}
/** Their name or number, given with the choice. */
const DETAILS = /^\W*(?:and |um |uh )*(?:my |the )?(?:name|number|phone|i'm\b|it's\b|this is\b)|^[\d\s().+-]+$/i;
/** Anything that takes a choice back, or puts it off. */
const NOT_SETTLED = /\b(?:not|no|nope|none|neither|nor|\w+n't|cannot|cant|wont|but|actually|instead|wait|hold (?:off|on)|check|think|ask|rather|unless|maybe|cancel|busy|change|sorry|different|another|how much|bye)\b/i;

/**
 * The slot the caller chose, when that is certain: a time or day that fits one
 * offer, "the first one" of what the agent really said, or a yes to a single
 * time. A later change of mind, or times offered after it, cancel it. Anything
 * unclear is null: the agent asks again, and nobody is booked for a time they refused.
 */
export function pickedSlot(slots: Slot[], ordered: { direction: string; body: string }[], tz = "UTC", now = new Date()): Slot | null {
  const turns = ordered.map((m) => ({ ...m, body: weekdays(m.body, tz, now) }));
  for (let i = turns.length - 1; i > 0; i--) {
    if (turns[i].direction !== "inbound") continue;
    let said = turns[i].body.replace(/[’‘]/g, "'").replace(/\b([ap])\.\s?m\b\.?/gi, "$1m").replace(/\b(?:no|not a) (?:problem|worries|rush|bother)\b/gi, " ");
    const offer = slotsIn(turns.slice(0, i).reverse().find((m) => m.direction === "outbound")?.body ?? "", slots);
    // An hour on its own is a choice only when it fits exactly one of the times just offered.
    said = said.split(/(?<=[,;!?.])\s+/).map((c) => {
      const hour = loneHour(c), fits = hour ? offer.found.filter((s) => s.label.includes(` ${hour}:00 `)) : [];
      return fits.length === 1 ? `at ${hour}:00,` : c;
    }).join(" ");
    const pick = choiceIn(said, offer, slots);
    if (pick === "nothing said") {
      // "And Mia too", once Leo is booked: the time was Leo's, and hers is still to be chosen.
      if (peopleFor(turns.slice(0, i + 1)).length > peopleFor(turns.slice(0, i)).length && turns.slice(0, i).some((m) => m.direction === "outbound" && claimsBooking(m.body))) return null;
      continue;
    }
    if (!pick) return null;
    const later = turns.slice(i + 1).filter((m) => m.direction === "outbound").map((m) => slotsIn(m.body, slots));
    return later.some((o) => !o.all || o.found.some((s) => s !== pick)) ? null : pick;
  }
  return null;
}

/** What one caller turn settles: a slot, null for anything unclear, or "nothing said" about times at all. */
function choiceIn(said: string, offer: { found: Slot[]; all: boolean }, slots: Slot[]): Slot | null | "nothing said" {
  const days = [...new Set([...said.matchAll(new RegExp(WEEKDAY, "gi"))].map((m) => m[1].toLowerCase()))];
  const timed = /\d:\d{2}\b/.test(digits(said));
  const position = offer.found.length > 0 && /\b(?:first|second|other|later)(?: one| slot| time)?\b/i.test(said);
  const clauses = said.split(/[,;!?]+|\.(?!\d)/).map((x) => x.trim()).filter(Boolean);
  const plainYes = offer.found.length > 0 && AFFIRM.test(said.trim()) && clauses.every((c) => choosing(c) || DETAILS.test(c));
  if (NOT_SETTLED.test(said)) return null;
  if (!days.length && !timed && !position) return plainYes ? (offer.all && offer.found.length === 1 ? offer.found[0] : null) : "nothing said";

  // The words around the day or time have to be a choice, and a question only counts when it names a time.
  const about = clauses.filter((c) => WEEKDAY.test(c) || /\d:\d{2}\b/.test(digits(c)) || (position && /\b(?:first|second|other|later)\b/i.test(c)));
  if (days.length > 1 || !about.every(choosing) || (/\?/.test(said) && !timed)) return null;
  const date = said.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/)?.[1];
  const onDate = (s: Slot) => !date || s.label.split(" ")[1] === date;

  if (timed) {
    const among = slotsIn(said, offer.found), named = among.all ? among : slotsIn(said, slots);
    return named.all && named.found.length === 1 && onDate(named.found[0]) ? named.found[0] : null;
  }
  if (days.length) {
    const onDay = offer.found.filter((s) => s.label.toLowerCase().startsWith(days[0]));
    return offer.all && onDay.length === 1 && onDate(onDay[0]) ? onDay[0] : null;
  }
  if (!offer.all) return null;
  return /\bfirst\b/i.test(said) ? offer.found[0] : offer.found.length === 2 ? offer.found[1] : null;
}

/**
 * For when pickedSlot can't tell: the one time the caller asked to have booked,
 * or the one the agent has just said is booked. Never a time only offered:
 * taking the first of those booked 10 AM for "don't book it yet".
 */
export function agreedSlot(slots: Slot[], callerText: string, reply: string, tz = "UTC", now = new Date()): Slot | null {
  const caller = callerText.replace(/[’‘]/g, "'");
  if (NOT_SETTLED.test(caller)) return null;
  const asked = slotsIn(weekdays(caller, tz, now), slots);
  if (!asked.all || asked.found.length > 1) return null;
  if (asked.found.length) return asked.found[0];
  const claim = slotsIn(weekdays(reply.split(/(?<=[.!?])\s+/).filter(claimsBooking).join(" "), tz, now), slots);
  return claim.all && claim.found.length === 1 ? claim.found[0] : null;
}

/** A pick from offered times; shared with name capture, which trusts a name said alongside one. */
const CHOICE = TIME_PICK;
const AFFIRM = /^(?:yes|yeah|yep|sure|ok(?:ay)?|perfect|great|sounds good|that works|book it|let'?s do it|go ahead)\b/i;
/**
 * Has the caller picked a time since times were first offered? Not only in
 * the latest turn: "the first one please", then "my name is Riley, 617…" is
 * a pick followed by the details booking needs. Offers count in words too
 * ("eleven o'clock in the morning, or half past two").
 */
function choseATime(ordered: { direction: string; body: string }[]): boolean {
  const firstOffer = ordered.findIndex((m) => m.direction === "outbound" && SPOKEN_TIME.test(m.body));
  if (firstOffer < 0) return false;
  return ordered.slice(firstOffer + 1).some((m, i, rest) => {
    if (m.direction !== "inbound") return false;
    if (CHOICE.test(m.body) || m.body.split(/(?<=[,;!?.])\s+/).some((c) => loneHour(c))) return true;
    // "Yes" to a single time the agent had just named is choosing it.
    const before = i > 0 ? rest[i - 1] : ordered[firstOffer];
    return AFFIRM.test(m.body.trim()) && before.direction === "outbound" && spokenTimes(before.body).length === 1;
  });
}

/** The caller can't talk now: the only time a callback is offered on a call the agent placed. */
const WANTS_A_PERSON = /\b(?:call (?:me|us) back|call ?back|ring (?:me|us)|someone|somebody|a person|human|manager|owner|speak (?:to|with)|talk to)\b/i;
const BUSY = /\b(?:busy|bad time|not (?:a good time|now|right now)|call (?:me )?(?:back|later)|later|driving|at work|in a meeting|can'?t talk)\b/i;

const ASKS_CALLBACK = /\b(?:call|ring|phone) (?:me|us)\b|\bcall ?back\b|\b(?:someone|somebody|colleague|team|manager|technician)\b.*\b(?:call|ring|phone)\b/i;

/** The reply ends by asking whether they want a callback, in the model's own words. "… or …?" is a choice, so a yes to it settles nothing. */
export function offersCallback(reply: string): boolean {
  const last = reply.trim().split(/(?<=[.!?])\s+/).at(-1) ?? "";
  return last.endsWith("?") && !/\bor\b/i.test(last) && /\b(?:call|ring|phone) you back\b|\bcall ?back\b|\bgive you a (?:call|ring)\b/i.test(last);
}

/** The preloaded slots cover the next few days at most. */
const NAMES_A_DAY = /\b(?:today|tomorrow|tonight|weekend|weeks?|months?|(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|june|july|august|september|october|november|december)\b|\d/i;

/**
 * "I've got you booked for Saturday at 9", said with no booking made. The
 * caller hangs up believing it and nobody comes.
 */
const BOOKING_CLAIM = /\b(?:(?:i|we)(?:'ve| have)\s+(?:got\s+you\s+|now\s+)?(?:booked|scheduled|confirmed)|you(?:'re| are)\s+(?:all\s+)?(?:booked|scheduled|confirmed)|booked\s+you|got\s+you\s+(?:booked|down)\s+for|(?:i|we)(?:'ll| will)\s+send\s+(?:you\s+)?(?:a|the)\s+confirmation)\b/i;

/**
 * Screen one sentence before it is spoken. Gate 2 runs after the turn, when a
 * caller has already heard every word, so the two failures seen on test
 * calls are stopped here instead: a booking claimed but not made is never
 * said, and the intensifiers Gate 2 holds a reply for are dropped from the
 * sentence rather than letting the whole reply be held ("We can definitely
 * send someone" → "We can send someone"). Guesses at the cause of a fault are
 * replaced too; `heard` is what the caller has said, so their own words stand.
 */
export function screenSentence(raw: string, booked: boolean, heard = ""): string | null {
  // "[laughs]", "(sighs)", "*chuckles*": Kokoro and Twilio <Say> read them aloud.
  const sentence = stripStageDirections(raw);
  if (!booked && BOOKING_CLAIM.test(sentence)) return null;
  // The 3B grading the caller out loud: "This response doesn't seem related to heating".
  if (/^(?:this|that|your) (?:response|statement|message|input|question) (?:does|is|appears|seems)/i.test(sentence) ||
      /\b(?:isn't|is not|not) relevant to (?:our|this) conversation\b/i.test(sentence)) return null;
  // A template slot the model left unfilled: "with Technician [Name]".
  const filled = sentence.replace(
    /\s*(?:with\s+)?(?:(?:our\s+)?(?:technician|tech|engineer|mr\.?|ms\.?|mrs\.?|dr\.?)\s+)?\[[^\]]*\]/gi, "",
  );
  // The same softening Gate 2's text path uses, so the two cannot drift.
  return withoutDiagnosis(softenIntensifiers(filled), heard) || null;
}

/** Records a sentence as said. The line that stands in for a guess is said once, however many guesses a reply makes. */
function unrepeated(sentence: string | null, said: string[]): string | null {
  const line = [NO_GUESS, NO_DIY].find((l) => sentence?.startsWith(l) && said.some((s) => s.startsWith(l)));
  const out = (line ? sentence!.slice(line.length).trim() : sentence) || null;
  if (out) said.push(out);
  return out;
}

/** Split a token stream into speakable sentences as soon as each completes. */
function makeSentencer(opts: { hadPrefix: boolean } = { hadPrefix: false }) {
  let buffer = "";
  let first = true;
  const tidy = (sentence: string) => {
    if (!first) return sentence;
    first = false;
    return cleanContinuation(sentence, opts.hadPrefix);
  };
  return {
    push(delta: string): string[] {
      buffer += delta;
      const out: string[] = [];
      // Emit on sentence-ending punctuation followed by whitespace.
      const re = /([^.!?]*[.!?]+)(\s+|$)/g;
      let consumed = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(buffer)) !== null) {
        const sentence = tidy(m[1].trim());
        if (sentence.length > 0) { out.push(sentence); consumed = m.index + m[0].length; }
        else consumed = m.index + m[0].length;
      }
      if (consumed > 0) buffer = buffer.slice(consumed);
      // Long clause with no punctuation yet — speak it anyway rather than stall.
      if (buffer.length > 160) {
        const cut = buffer.lastIndexOf(" ", 160);
        if (cut > 40) {
          const chunk = tidy(buffer.slice(0, cut).trim());
          if (chunk) out.push(chunk);
          buffer = buffer.slice(cut + 1);
        }
      }
      return out;
    },
    flush(): string | null {
      const rest = tidy(buffer.trim());
      buffer = "";
      return rest.length > 0 ? rest : null;
    },
  };
}

export async function* runVoiceTurn(opts: {
  conversationId: string;
  inboundMessageId?: string;
  /**
   * The turn was started on a guess at what the caller said, before speech
   * recognition confirmed it. Irreversible tools are withheld: booking a job
   * from a misheard sentence is far worse than the second of latency the
   * guess was saving.
   */
  speculative?: boolean;
  /** Aborted when the caller talks over the reply or hangs up. Ignored once a booking is made. */
  signal?: AbortSignal;
}): AsyncGenerator<VoiceEvent> {
  const started = Date.now();
  let firstWordMs: number | null = null;

  const conversation = await db.query.conversations.findFirst({
    where: eq(conversations.id, opts.conversationId),
  });
  if (!conversation) { yield { type: "error", message: "conversation not found" }; return; }

  const [tenant, contact] = await Promise.all([
    db.query.tenants.findFirst({ where: eq(tenants.id, conversation.tenantId) }),
    db.query.contacts.findFirst({ where: eq(contacts.id, conversation.contactId) }),
  ]);
  if (!tenant || !contact) { yield { type: "error", message: "tenant or contact missing" }; return; }

  /**
   * The caller carried on and this turn was replaced by the joined one, which
   * deletes its inbound message. Half a sentence must not book or be answered.
   */
  const discarded = async () => Boolean(opts.inboundMessageId) && !(await db.query.messages.findFirst({
    columns: { id: true }, where: eq(messagesTable.id, opts.inboundMessageId!),
  }));

  const location = await mainLocation(tenant.id);

  const history = await db.query.messages.findMany({
    where: eq(messagesTable.conversationId, conversation.id),
    orderBy: desc(messagesTable.createdAt),
    limit: VOICE_HISTORY_LIMIT,
  });
  const ordered = history.reverse();
  const latestInbound = [...ordered].reverse().find((m) => m.direction === "inbound");

  const ctx: AgentContext = {
    tenant, contactId: contact.id, conversationId: conversation.id, location,
    heard: ordered.filter((m) => m.direction === "inbound").map((m) => m.body).join("\n"),
  };

  const offeredSlot = slotOffered(ordered);
  // A call the agent placed (the route's outbound opener): its whole point is
  // a booked visit, so scheduling is always in play.
  const outboundCall = ordered
    .map((m) => (m.meta as { outboundCall?: OutboundCall } | null)?.outboundCall)
    .find(Boolean);
  const schedulingInPlay = inPlay(ordered) || Boolean(outboundCall);
  const latestText = latestInbound?.body ?? "";
  const callerSaid = ordered.filter((m) => m.direction === "inbound").map((m) => m.body).join(" ");
  let activeTools = toolsFor({
    hasName: Boolean(contact.displayName),
    hasPhone: Boolean(contact.primaryPhone),
    offeredSlot,
    schedulingInPlay,
    choseTime: choseATime(ordered),
    // Nor on their first words, unless they ask for one: "I was thinking about
    // a heat pump" got "would you like a call back?" instead of a conversation.
    callbackAllowed: BUSY.test(latestText) || WANTS_A_PERSON.test(latestText) ||
      (!outboundCall && ordered.filter((m) => m.direction === "inbound").length > 1),
  }).filter((t) => !(opts.speculative && t.name === "book_appointment"));

  // Their last two turns: a fault is often told in pieces.
  const lately = ordered.filter((m) => m.direction === "inbound").slice(-2).map((m) => m.body).join(" ");
  const human = makeSpoken(lately, ordered.filter((m) => m.direction === "outbound").slice(-2).map((m) => m.body));

  // Gate 1 runs before any generation — an escalation must not wait on tokens.
  if (latestInbound) {
    const verdict = screenInbound(latestInbound.body, tenant.settings ?? {});
    // After talk of suicide, asking for a person is part of that, not a handover to sales staff.
    const open = await openCrisis(conversation.id, tenant.country), followUp = verdict.safety ? null : open;
    if (verdict.escalate && !followUp) {
      // Escalating texts staff now, so it is never done on a guess: the
      // client sends the confirmed turn, which lands here for real.
      if (opts.speculative) {
        if (opts.inboundMessageId) {
          await db.delete(messagesTable).where(eq(messagesTable.id, opts.inboundMessageId));
        }
        yield { type: "declined", reason: "an escalation is never acted on from a guess" };
        return;
      }
      // Spoken before the staff alert (one Twilio call): on a gas smell the
      // caller needs to hear "leave the house" first, and nobody should be
      // left in silence with the AI paused.
      const businessName = tenant.settings?.businessName ?? tenant.name;
      const text = verdict.safety ? dangerReply(verdict, businessName, tenant.country) : handoffReply(businessName);
      for (const sentence of text.split(/(?<=[.!?])\s+/)) {
        yield { type: "sentence", text: sentence, msSinceStart: Date.now() - started };
      }
      const firstWordMs = Date.now() - started;
      await executeTool(ctx, "escalate_to_human", {
        reason: `${verdict.reason}: ${verdict.trigger}`, urgency: "now",
      });
      await db.insert(messagesTable).values({
        tenantId: tenant.id, conversationId: conversation.id,
        direction: "outbound", channel: "voice", authorType: "ai", body: text, status: "sent",
      });
      await db.insert(agentRuns).values({
        tenantId: tenant.id, conversationId: conversation.id,
        inboundMessageId: opts.inboundMessageId ?? null,
        model: verdict.safety ? "guardrail:safety" : "guardrail:handoff", toolCalls: [],
        inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
        latencyMs: Date.now() - started, costUsd: "0", outcome: "escalated",
      });
      yield { type: "escalated", reason: `${verdict.reason}: ${verdict.trigger}`, crisis: verdict.crisis || Boolean(open) };
      yield {
        type: "done", fullText: text, latencyMs: Date.now() - started, firstWordMs,
        provider: "guardrail", model: verdict.safety ? "safety" : "handoff",
      };
      return;
    }

    // Asked whether this is a person: answered truthfully without the model.
    // So is anything said after talk of suicide, until they take it back.
    if (verdict.disclose || followUp) {
      const text = followUp ?? disclosureReply(tenant.settings?.businessName ?? tenant.name);
      yield { type: "sentence", text, msSinceStart: Date.now() - started };
      await db.insert(messagesTable).values({
        tenantId: tenant.id, conversationId: conversation.id,
        direction: "outbound", channel: "voice", authorType: "ai", body: text, status: "sent",
      });
      await db.insert(agentRuns).values({
        tenantId: tenant.id, conversationId: conversation.id,
        inboundMessageId: opts.inboundMessageId ?? null,
        model: followUp ? "guardrail:crisis" : "guardrail:disclosure", toolCalls: [],
        inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
        latencyMs: Date.now() - started, costUsd: "0", outcome: "replied",
      });
      yield {
        type: "done", fullText: text, latencyMs: Date.now() - started,
        firstWordMs: Date.now() - started, provider: "guardrail", model: followUp ? "crisis" : "disclosure",
      };
      return;
    }
  }

  const aiCaller = ordered.some((m) => m.direction === "inbound" && isAiCaller(m.body));
  // Nobody to win back: later lists leave this contact out.
  if (aiCaller && !opts.speculative && !contact.tags.includes("ai_caller")) {
    await db.update(contacts).set({ tags: [...contact.tags, "ai_caller"] }).where(eq(contacts.id, contact.id));
  }

  // Scope gate — answered without a model call, so an off-topic question
  // costs no tokens and no latency. Work the business says it doesn't do is
  // declined here too, or noted for the model when the rule can't be sure.
  let notOffered: string | null = null;
  let ownWords = "";
  if (latestInbound) {
    const businessName = tenant.settings?.businessName ?? tenant.name;
    const services = await db.query.knowledgeFacts.findMany({
      where: and(eq(knowledgeFacts.tenantId, tenant.id), eq(knowledgeFacts.category, "services")),
    });
    ownWords = [businessName, ...(tenant.settings?.domainTerms ?? []), ...services.filter((x) => !/^not offered$/i.test(x.key)).map((x) => x.value)].join(" ");
    const scope = screenScope(latestInbound.body, businessName, ownWords);
    const refused = scope.inScope ? readNotOffered(latestInbound.body, services, tenant.settings?.domainTerms) : null;
    if (refused?.kind === "note") notOffered = refused.note;
    const redirect = !scope.inScope ? scope
      : refused?.kind === "decline" ? { kind: "not_offered", reply: refused.reply } : null;
    if (redirect) {
      await db.insert(messagesTable).values({
        tenantId: tenant.id, conversationId: conversation.id,
        direction: "outbound", channel: "voice", authorType: "ai",
        body: redirect.reply, status: "sent", meta: { scopeRedirect: redirect.kind },
      });
      yield { type: "sentence", text: redirect.reply, msSinceStart: Date.now() - started };
      yield {
        type: "done", fullText: redirect.reply, latencyMs: Date.now() - started,
        firstWordMs: Date.now() - started, provider: "scope-guard", model: "n/a",
      };
      return;
    }
  }

  /**
   * The caller is answering an offered callback.
   *
   * A handover only happens on an explicit yes. A no carries on normally, and
   * anything ambiguous is treated as neither — stranding someone because
   * "no, it's fine" was misread as agreement is the failure that matters here.
   */
  const lastOutbound = [...ordered].reverse().find((m) => m.direction === "outbound");
  const callbackPending = Boolean(lastOutbound?.meta?.callbackOffered);

  if (callbackPending && latestInbound) {
    const answer = readAgreement(latestInbound.body);
    // "Yes book it" after a callback offer asks for the booking, not the callback.
    if (answer === "yes" && !BOOK_REQUEST.test(latestInbound.body)) {
      await executeTool(ctx, "escalate_to_human", {
        reason: "caller accepted a callback", urgency: "soon",
      });
      const line = "Great — I'll have a colleague call you back shortly.";
      await db.insert(messagesTable).values({
        tenantId: tenant.id, conversationId: conversation.id,
        direction: "outbound", channel: "voice", authorType: "ai",
        body: line, status: "sent", meta: { handover: true },
      });
      yield { type: "sentence", text: line, msSinceStart: Date.now() - started };
      yield { type: "escalated", reason: "caller accepted a callback" };
      yield {
        type: "done", fullText: line, latencyMs: Date.now() - started,
        firstWordMs: Date.now() - started, provider: "handover", model: "n/a",
      };
      return;
    }
  }

  // Budget gate — a conversation this long belongs to a person.
  const aiTurns = ordered.filter((m) => m.direction === "outbound" && m.authorType === "ai").length;
  if (overBudget(aiTurns)) {
    await executeTool(ctx, "escalate_to_human", {
      reason: `conversation exceeded ${MAX_AI_TURNS} AI turns`, urgency: "soon",
    });
    const handoff = "Let me get a colleague to pick this up with you — someone will call you shortly.";
    yield { type: "sentence", text: handoff, msSinceStart: Date.now() - started };
    yield { type: "escalated", reason: "turn budget exceeded" };
    yield {
      type: "done", fullText: handoff, latencyMs: Date.now() - started,
      firstWordMs: Date.now() - started, provider: "budget-guard", model: "n/a",
    };
    return;
  }

  const businessNameForRoute = tenant.settings?.businessName ?? tenant.name;
  const route = latestInbound
    ? await routeTurn(
        tenant.id, latestInbound.body, businessNameForRoute,
        [...ordered].reverse().find((m) => m.direction === "outbound")?.body,
        tenant.settings?.domainTerms, ownWords,
      )
    : null;

  /**
   * Fast path.
   *
   * A question with one fixed answer is served from the tenant's own verified
   * facts with no generation at all. Everything else that matches a known
   * intent gets an opener spoken immediately, so the caller hears a reply at
   * ~0ms while the model writes the substance behind it.
   */
  let spokenPrefix: string | null = null;
  if (latestInbound) {
    const agentHasSpoken = ordered.some((m) => m.direction === "outbound");
    const recentReplies = ordered
      .filter((m) => m.direction === "outbound")
      .slice(-6)
      .map((m) => m.body);
    const fast = await resolveFastPath(
      tenant.id, latestInbound.body, Math.random(),
      { alreadySpoken: agentHasSpoken, recent: recentReplies });

    if (fast.kind === "full") {
      await db.insert(messagesTable).values({
        tenantId: tenant.id, conversationId: conversation.id,
        direction: "outbound", channel: "voice", authorType: "ai",
        body: fast.text, status: "sent", meta: { fastPath: fast.factKey },
      });
      yield { type: "sentence", text: fast.text, msSinceStart: Date.now() - started };
      void qualifyFromTranscript(conversation.id).catch(() => {});
      yield {
        type: "done", fullText: fast.text, latencyMs: Date.now() - started,
        firstWordMs: Date.now() - started, provider: "fast-path", model: fast.factKey,
      };
      return;
    }

    if (fast.kind === "prefix") {
      // "Sure, we can sort that" must not come before "that isn't something we do".
      spokenPrefix = notOffered ? "Okay, so." : fast.text;
      firstWordMs = Date.now() - started;
      yield { type: "sentence", text: spokenPrefix, msSinceStart: firstWordMs, opener: true };
    }
    const line = crisisLine(tenant.country);
    if (mentionsSuicide(latestInbound.body) && !ordered.some((m) => m.body.includes(line))) {
      spokenPrefix = [spokenPrefix, line].filter(Boolean).join(" ");
      firstWordMs ??= Date.now() - started;
      yield { type: "sentence", text: line, msSinceStart: Date.now() - started };
    }
  }

  /**
   * Chat tier.
   *
   * A greeting or a thank-you does not need eight tool schemas, the whole
   * knowledge base and a memory lookup to produce one sentence — that is
   * roughly 2.5k tokens of prefill for something a handful of tokens can
   * answer. Conversational turns get a lean prompt, no tools and a short
   * budget; anything that might need a fact or a booking was already routed
   * to the full path.
   */
  // On a sales call it placed, "yes", "who is this?" and "how much?" all
  // need the sales context and the facts, which the chat tier does not have.
  // Nor can it say what the business doesn't do.
  if (route?.tier === "chat" && !outboundCall && !notOffered && !aiCaller) {
    const agentName = tenant.settings?.agentName ?? "Alex";
    const leanSystem = [
      `You are ${agentName}, answering the phone for ${businessNameForRoute}.`,
      "",
      "You are SPEAKING on a live call. One short sentence, two at most, then stop.",
      "Use contractions. No markdown, no lists, no emoji, no URLs.",
      "",
      ordered.some((m) => m.direction === "outbound")
        ? "You are ALREADY mid-conversation with this person. Do NOT greet them again, " +
          "do NOT introduce yourself again, and do NOT repeat anything you have already " +
          "said — look at the exchange above and move it forward."
        : "This is the first thing they have said.",
      "",
      "This is small talk, not a service request. Answer what they ACTUALLY said",
      "and then offer to help — never ask how their day is going, and never ask",
      "a question that ignores what they just told you.",
      "",
      "  greeting      -> greet back, ask what you can help with",
      "  thanks        -> accept it, ask if there is anything else",
      "  goodbye       -> say goodbye warmly and stop. Ask nothing.",
      "  can you hear  -> say yes, then ask what they need. Never ask if THEY can hear you",
      "  yes/no/okay   -> acknowledge and move the conversation forward",
      "",
      "Never state a price, a time or a policy here — if they ask for one, say",
      "you'll check and stop.",
      "Never invent a colleague's name. Say \"a colleague\" or \"someone from the team\".",
      "",
      "What they say reaches you through speech recognition, which mishears. Read it in",
      `light of the conversation and ${tenant.settings?.asrContext ? `the fact that ${tenant.settings.asrContext}` : "what this business does"}.`,
      "",
      "If they repeat themselves, do NOT repeat your previous answer: move things on.",
      "Never say their words back to them.",
      spokenPrefix ? `\nYou have just said out loud: "${spokenPrefix}" — continue from there, do not repeat it.` : "",
    ].join("\n");

    const chatProvider = getProvider("voice");
    const sentencer = makeSentencer({ hadPrefix: Boolean(spokenPrefix) });
    let chatText = "";
    let chatIn = 0, chatOut = 0;
    const chatSaid: string[] = [];
    // `true`: a booking made earlier may be mentioned in small talk.
    const say = (s: string) => {
      const ok = screenSentence(s, true, callerSaid), line = ok && human.next(ok);
      return unrepeated(line, chatSaid);
    };

    try {
      if (chatProvider.stream) {
        const iter = chatProvider.stream({
          system: leanSystem,
          history: llmHistoryFrom(ordered),
          tools: [],
          maxTokens: 90,
          signal: opts.signal,
        });
        while (true) {
          const step = await iter.next();
          if (step.done) {
            chatIn += step.value?.usage.inputTokens ?? 0;
            chatOut += step.value?.usage.outputTokens ?? 0;
            break;
          }
          firstWordMs ??= Date.now() - started;
          chatText += step.value;
          for (const sent of sentencer.push(step.value)) {
            const text = say(sent);
            if (text) yield { type: "sentence", text, msSinceStart: Date.now() - started };
          }
        }
      } else {
        const turn = await chatProvider.complete({
          system: leanSystem, history: llmHistoryFrom(ordered), tools: [], maxTokens: 90, signal: opts.signal,
        });
        chatText = turn.text;
        chatIn += turn.usage.inputTokens;
        chatOut += turn.usage.outputTokens;
        firstWordMs ??= Date.now() - started;
        for (const sent of sentencer.push(turn.text)) {
          const text = say(sent);
          if (text) yield { type: "sentence", text, msSinceStart: Date.now() - started };
        }
      }
      const rest = sentencer.flush();
      const last = rest && say(rest);
      if (last) yield { type: "sentence", text: last, msSinceStart: Date.now() - started };
      const leftover = chatSaid.length ? null : human.leftover();
      if (leftover) { chatSaid.push(leftover); yield { type: "sentence", text: leftover, msSinceStart: Date.now() - started }; }
      chatText = chatSaid.join(" ");
    } catch {
      if (opts.signal?.aborted) return;
      chatText = "";
    }

    const spoken = (spokenPrefix ? `${spokenPrefix} ${chatText}` : chatText).trim()
      || "Sorry, could you say that again?";
    if (!chatText.trim() && !spokenPrefix) {
      yield { type: "sentence", text: spoken, msSinceStart: Date.now() - started };
      firstWordMs ??= Date.now() - started;
    }

    if (await discarded()) return;
    await db.insert(messagesTable).values({
      tenantId: tenant.id, conversationId: conversation.id,
      direction: "outbound", channel: "voice", authorType: "ai",
      body: spoken, status: "sent", meta: { tier: "chat" },
    });

    await db.insert(agentRuns).values({
      tenantId: tenant.id, conversationId: conversation.id,
      inboundMessageId: opts.inboundMessageId ?? null,
      model: `${chatProvider.id}:${chatProvider.model}:chat`,
      toolCalls: [], inputTokens: chatIn, outputTokens: chatOut, cacheReadTokens: 0,
      latencyMs: Date.now() - started,
      costUsd: chatProvider.costUsd({ inputTokens: chatIn, outputTokens: chatOut, cacheReadTokens: 0 }).toFixed(6),
      outcome: "replied",
    });

    yield {
      type: "done", fullText: spoken, latencyMs: Date.now() - started,
      firstWordMs, provider: `${chatProvider.id}:chat`, model: chatProvider.model,
    };
    return;
  }

  const [knowledge, memories] = await Promise.all([
    loadKnowledge(tenant.id),
    recall(contact.id, 10),
  ]);

  const built = buildSystemPrompt({
    tenant, contact, location, channel: "voice", knowledge, memories,
  });
  const system = built.system;

  /**
   * Per-turn notes go in `context`, never `system`. `system` is the stable
   * prefix the prompt cache reuses across turns — that split is what took
   * first-word latency from 22.8s to 1.1s — and anything appended to it
   * would invalidate the cache on every turn.
   */
  const notes: string[] = [];

  // The caller has already heard an opener: continue, do not restart.
  if (spokenPrefix) {
    notes.push(
      `# Already said\nYou have just said out loud: "${spokenPrefix}". The caller heard it. ` +
      `Carry straight on — do not repeat it, greet again, or open with another acknowledgement.`,
    );
  }

  /**
   * Asked for AC options, the agent read out appointment times; the caller
   * said "AC" to correct it and got the same answer word for word. A short
   * reply straight after an answer usually means "that is not what I meant".
   * Quoting the previous reply makes that visible to a small model.
   */
  const lastReply = [...ordered].reverse().find((m) => m.direction === "outbound")?.body;
  if (lastReply) {
    notes.push(
      `# Your previous reply\n"${lastReply.slice(0, 400)}"\nDo NOT repeat it or say anything ` +
      `close to it. If the caller's latest words are short, a repeat or a correction, you ` +
      `misunderstood them — re-read what they asked and answer that instead.`,
    );
  }

  /**
   * Times come from the calendar, not the model. Told to "ALWAYS call
   * check_availability", the 3B model still made slots up ("2:30 to 4:00 PM")
   * and Gate 2 held the reply, leaving the caller with nothing. While
   * scheduling is in play, check the calendar here (a read, a few ms) and
   * hand the model the real slots — every turn, not only the first: once
   * times were offered, the next turn could not see the list and offered
   * "11:15", which is not a slot, and booking needs the exact start time.
   * It also saves the tool round trip, which on a call is a second generation.
   */
  const toolRecords: ToolCallRecord[] = [];
  if (schedulingInPlay && activeTools.some((t) => t.name === "check_availability")) {
    // "Saturday?", then "nine works": the day still stands until another is named.
    const tz = location?.timezone ?? tenant.timezone;
    const day = NAMES_A_DAY.test(latestText.replace(/\d+/g, "")) ? namedDay(latestText, tz)
      : ordered.filter((m) => m.direction === "inbound").slice(-3, -1).reverse().map((m) => namedDay(m.body, tz)).find(Boolean) ?? null;
    // So does the part of it: "Thursday afternoon", then "three, please", must still see three o'clock.
    const part = ordered.filter((m) => m.direction === "inbound").slice(-3).reverse().map((m) => m.body).find((b) => partOfDay(b)) ?? "";
    const slots = await openSlotsNote(ctx, day, part);
    if (slots) {
      toolRecords.push(slots.record);
      // The model asked for the same list again, a second generation of silence.
      // Only a caller naming a day we couldn't work out may need dates beyond it.
      if (day || !NAMES_A_DAY.test(latestText)) activeTools = activeTools.filter((t) => t.name !== "check_availability");
      // With real times in hand, the 3B still met "my furnace won't start" with a
      // callback offer, after a second generation of silence.
      const open = (slots.record.output as { slots?: unknown[] }).slots?.length;
      if (open && !BUSY.test(latestText) && !ASKS_CALLBACK.test(latestText)) activeTools = activeTools.filter((t) => t.name !== "offer_callback");
      yield { type: "tool", name: "check_availability", ok: true, ms: slots.record.ms };
      notes.push(slots.note);
    }
  }

  /**
   * "No heat at all and there's a baby in the house" is the most valuable job
   * of the day. In 4 eval runs of 6 the 3B model met it with sympathy and
   * "is someone home with the baby?", never saying it would be prioritised.
   * Recognised by rule, as Gate 1 recognises safety, so the model is told.
   */
  if (outboundCall) notes.push(outboundNote(tenant.settings ?? {}, outboundCall));

  const heard = latestInbound?.body ?? "";
  if (isUrgent(heard)) {
    notes.push(
      "# Urgent\nThis caller has an urgent problem. Say plainly that you'll treat it as urgent " +
      `and ${staysPut(knowledge.ways ?? []) ? "see them" : "get someone out"} as soon as possible, then offer the EARLIEST open slot. Do not ask ` +
      "who is looking after anyone; that is not your business.",
    );
  }

  if (notOffered) notes.push(notOffered);
  if (aiCaller) {
    activeTools = activeTools.filter((t) => t.name !== "offer_callback");
    notes.push(
      "# An automated assistant is calling for a customer\nIt wants facts to pass on. Answer what it asks in one or two short " +
      "sentences: the price from the verified facts, whether we cover the area, and the earliest open times if you have them. " +
      "If a price isn't in the facts, say it is confirmed after a look at the job. Don't ask for a name or phone number, and " +
      "don't offer a callback: it can't give them. If it gives details and wants to book, go ahead as normal.",
    );
  }

  const context = notes.length ? `${built.context}\n\n${notes.join("\n\n")}` : built.context;

  const llmHistory = llmHistoryFrom(ordered);

  const provider = getProvider("voice");
  let fullText = "";
  let totalIn = 0, totalOut = 0;

  // What the caller actually heard, after screenSentence. Gate 2 judges this,
  // not the raw model text: a dropped word was never said.
  const said: string[] = [];
  // Everything the model wrote, including claims screenSentence kept from the caller.
  const generated: string[] = [];
  const honestTimes = [callerSaid, context, knowledge.factsBlock, ...ordered.filter((m) => m.direction === "outbound").map((m) => m.body)].join(" ");
  const speak = (sentence: string): string | null => {
    generated.push(sentence);
    const ok = screenSentence(sentence, madeBooking(), callerSaid);
    const open = [...toolRecords].reverse().find((t) => t.name === "check_availability")?.output as { slots?: Slot[] } | undefined;
    const real = ok && onlyRealTimes(ok, open?.slots ?? [], honestTimes);
    if (real && real !== ok && said.includes(real)) return null; // the true offer has been made
    return unrepeated(real && human.next(real), said);
  };

  /** The 3B asks to book and leaves the time out. The caller chose one, so it is filled in, never guessed. */
  const withPickedTime = (call: { name: string; input: Record<string, unknown> }) => {
    if (call.name !== "book_appointment" || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(call.input.starts_at ?? ""))) return call.input;
    const open = [...toolRecords].reverse().find((t) => t.name === "check_availability")?.output as { slots?: Slot[] } | undefined;
    const slot = pickedSlot(open?.slots ?? [], ordered, location?.timezone ?? tenant.timezone);
    return slot ? { ...call.input, starts_at: slot.starts_at } : call.input;
  };

  const madeBooking = () => toolRecords.some(
    (t) => t.name === "book_appointment" && (t.output as { ok?: boolean } | null)?.ok !== false,
  );
  // A booking that exists must still be announced, so from then on nothing stops the turn.
  const signal = () => (madeBooking() ? undefined : opts.signal);
  const stopped = async () => !madeBooking() && (Boolean(opts.signal?.aborted) || await discarded());
  /** Talked over partway: history keeps what was said so far, or the agent forgets it spoke. */
  const keepPartial = async () => {
    const partial = [spokenPrefix, ...said].filter(Boolean).join(" ");
    if (!partial || opts.speculative || await discarded()) return;
    await db.insert(messagesTable).values({
      tenantId: tenant.id, conversationId: conversation.id,
      direction: "outbound", channel: "voice", authorType: "ai",
      body: partial, status: "sent", meta: { interrupted: true },
    });
  };

  try {
    for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
      const sentencer = makeSentencer({ hadPrefix: Boolean(spokenPrefix) });
      let turnText = "";

      if (!provider.stream) {
        // Provider cannot stream — fall back to one blocking call.
        const turn = await provider.complete({ system, context, history: llmHistory, tools: activeTools, signal: signal() });
        turnText = turn.text;
        if (turn.text) {
          firstWordMs ??= Date.now() - started;
          for (const s of [...sentencer.push(turn.text), sentencer.flush()]) {
            const text = s && speak(s);
            if (text) yield { type: "sentence", text, msSinceStart: Date.now() - started };
          }
        }
        totalIn += turn.usage.inputTokens; totalOut += turn.usage.outputTokens;

        if (turn.toolCalls.length === 0) { fullText += turnText; break; }
        llmHistory.push({ role: "assistant", content: turn.text, toolCalls: turn.toolCalls });
        for (const call of turn.toolCalls) {
          if (await stopped()) return;
          const t0 = Date.now();
          call.input = withPickedTime(call);
          const result = await executeTool(ctx, call.name, call.input).catch((e) => ({ ok: false, error: String(e) }));
          const ms = Date.now() - t0;
          toolRecords.push({ name: call.name, input: call.input, output: result, ms });
          human.resume();
          yield { type: "tool", name: call.name, ok: (result as { ok?: boolean }).ok !== false, ms };
          llmHistory.push({ role: "tool", toolCallId: call.id, name: call.name, content: JSON.stringify(result) });
        }
        fullText += turnText;
        continue;
      }

      const iter = provider.stream({ system, context, history: llmHistory, tools: activeTools, signal: signal() });
      let final: Awaited<ReturnType<typeof provider.complete>> | undefined;

      while (true) {
        const step = await iter.next();
        if (step.done) { final = step.value; break; }
        turnText += step.value;
        // A small model sometimes types its tool call as JSON instead of
        // making it. Never speak that; the provider salvages it into a real
        // call when the stream ends.
        if (/^\s*\{/.test(turnText)) continue;
        firstWordMs ??= Date.now() - started;
        for (const s of sentencer.push(step.value)) {
          const text = speak(s);
          if (text) yield { type: "sentence", text, msSinceStart: Date.now() - started };
        }
      }

      const typedToolCall = /^\s*\{/.test(turnText);
      const rest = typedToolCall ? null : sentencer.flush();
      const restText = rest && speak(rest);
      if (restText) yield { type: "sentence", text: restText, msSinceStart: Date.now() - started };
      const wrote = typedToolCall ? "" : turnText;

      totalIn += final?.usage.inputTokens ?? 0;
      totalOut += final?.usage.outputTokens ?? 0;
      fullText += wrote;

      const calls = final?.toolCalls ?? [];
      if (calls.length === 0) break;

      llmHistory.push({ role: "assistant", content: wrote, toolCalls: calls });
      for (const call of calls) {
        if (await stopped()) return;
        const t0 = Date.now();
        call.input = withPickedTime(call);
        const result = await executeTool(ctx, call.name, call.input).catch((e) => ({ ok: false, error: String(e) }));
        const ms = Date.now() - t0;
        toolRecords.push({ name: call.name, input: call.input, output: result, ms });
        human.resume();
        yield { type: "tool", name: call.name, ok: (result as { ok?: boolean }).ok !== false, ms };
        llmHistory.push({ role: "tool", toolCallId: call.id, name: call.name, content: JSON.stringify(result) });

        // A genuine handover ends the turn: the caller is told once and the
        // agent stops. Continuing to generate after announcing a transfer is
        // what produced "handed to a human" followed by more agent chatter.
        if (call.name === "escalate_to_human") {
          const line = "Let me get a colleague to call you back about that — someone will be in touch shortly.";
          yield { type: "sentence", text: line, msSinceStart: Date.now() - started };
          yield { type: "escalated", reason: String(call.input.reason ?? "agent decided") };
          firstWordMs ??= Date.now() - started;
          await db.insert(messagesTable).values({
            tenantId: tenant.id, conversationId: conversation.id,
            direction: "outbound", channel: "voice", authorType: "ai",
            body: line, status: "sent", meta: { handover: true },
          });
          yield {
            type: "done", fullText: line, latencyMs: Date.now() - started,
            firstWordMs, provider: provider.id, model: provider.model,
          };
          return;
        }
      }
    }
  } catch (err) {
    if (await stopped()) { await keepPartial(); return; }
    yield { type: "error", message: err instanceof Error ? err.message : String(err) };
    return;
  }

  const leftover = said.length ? null : human.leftover();
  if (leftover) { said.push(leftover); yield { type: "sentence", text: leftover, msSinceStart: Date.now() - started }; }
  fullText = said.join(" ");

  /**
   * A booking the agent announces must exist. The 3B model says "we have a
   * booking for Tuesday at 9:30 AM" without ever calling book_appointment, and
   * the caller hangs up thinking they are booked while nothing is in the
   * calendar. So when the agent claims a booking, or the caller asks for one
   * outright, and the time agreed on is one of the open slots, book it here.
   */
  const bookedThisTurn = madeBooking();
  if (!bookedThisTurn && !opts.speculative && contact.displayName && contact.primaryPhone &&
      (claimsBooking(generated.join(" ")) || promisesBooking(generated.join(" ")) || BOOK_REQUEST.test(latestText))) {
    const availability = [...toolRecords].reverse().find((t) => t.name === "check_availability");
    const slots = ((availability?.output as { slots?: Slot[] } | null)?.slots) ?? [];
    // A promise alone books only a time the caller chose in so many words.
    const slot = pickedSlot(slots, ordered, location?.timezone ?? tenant.timezone)
      ?? (claimsBooking(generated.join(" ")) || BOOK_REQUEST.test(latestText)
        ? agreedSlot(slots, latestText, generated.join(" "), location?.timezone ?? tenant.timezone) : null);
    if (slot) {
      if (await stopped()) return;
      const lead = await db.query.leads.findFirst({
        where: eq(leads.conversationId, conversation.id), orderBy: desc(leads.createdAt),
      });
      const input = { service: lead?.service ?? "service visit", starts_at: slot.starts_at };
      const t0 = Date.now();
      const result = await executeTool(ctx, "book_appointment", input).catch((e) => ({ ok: false, error: String(e) }));
      const ms = Date.now() - t0;
      toolRecords.push({ name: "book_appointment", input, output: result, ms });
      const ok = (result as { ok?: boolean }).ok !== false;
      yield { type: "tool", name: "book_appointment", ok, ms };
      if (ok && !claimsBooking(fullText)) {
        const who = (result as { booked_for?: string }).booked_for;
        const line = who ? `${who[0].toUpperCase()}${who.slice(1)} is booked for ${slot.label}.` : `You're booked for ${slot.label}.`;
        said.push(line);
        fullText = said.join(" ");
        yield { type: "sentence", text: line, msSinceStart: Date.now() - started };
      }
    }
  }

  /**
   * Silence is the worst possible outcome on a phone call.
   *
   * A turn can end with no text at all: the model emits only a tool call, or
   * the only call it made was dropped as unoffered. The caller then hears
   * nothing and assumes the line is dead — which is exactly what happened to
   * "hello can you talk to me", where the model called escalate_to_human and
   * said nothing.
   *
   * So: if an escalation fired, say the handoff line. Otherwise retry once
   * with no tools at all, which forces prose. Only if that also comes back
   * empty do we fall back to a fixed line.
   */
  if (!fullText.trim()) {
    const escalatedThisTurn = toolRecords.some((t) => t.name === "escalate_to_human");

    if (escalatedThisTurn) {
      fullText = "Let me get a colleague to help you with that — someone will call you right back.";
    } else {
      try {
        const retry = await provider.complete({ system, history: llmHistory, tools: [], signal: signal() });
        fullText = retry.text.trim();
        totalIn += retry.usage.inputTokens;
        totalOut += retry.usage.outputTokens;
      } catch {
        /* fall through to the fixed line */
      }
    }

    const lines = fullText.split(/(?<=[.!?])\s+/).filter(Boolean)
      .map((s) => screenSentence(s, false, callerSaid))
      .map((s) => s && human.next(onlyRealTimes(s, [], honestTimes))).filter((s): s is string => Boolean(s));
    if (lines.length === 0) lines.push(human.leftover() ?? "Sorry, could you say that again?");
    fullText = lines.join(" ");

    for (const sentence of lines) {
      yield { type: "sentence", text: sentence, msSinceStart: Date.now() - started };
    }
    firstWordMs ??= Date.now() - started;
  }

  // Gate 2. Already spoken, so this records the violation for review rather
  // than blocking — the tradeoff streaming forces, and the reason the price
  // guard also lives in the prompt as a hard rule.
  const verdict = screenOutbound(fullText, tenant.settings ?? {}, {
    availabilityChecked: await availabilityChecked(conversation.id, toolRecords),
    facts: `${system}\n${JSON.stringify(toolRecords.map((t) => t.output))}`,
  });
  if (!verdict.allow) {
    toolRecords.push({ name: "__guardrail", input: { text: fullText }, output: verdict, ms: 0, blocked: verdict.holdReason });
    yield { type: "held", reason: verdict.holdReason ?? "guardrail" };
  }

  // After a booking the confirmation stays on record, whatever came next.
  if (!madeBooking() && await discarded()) return;

  const storedText = spokenPrefix ? `${spokenPrefix} ${fullText}`.trim() : fullText;
  if (storedText.trim()) {
    await db.insert(messagesTable).values({
      tenantId: tenant.id, conversationId: conversation.id,
      direction: "outbound", channel: "voice", authorType: "ai",
      body: storedText.trim(),
      status: verdict.allow ? "sent" : "held_for_review",
      meta: {
        ...(verdict.allow ? {} : { holdReason: verdict.holdReason, alreadySpoken: true }),
        // Lets the next turn recognise a yes as accepting the callback.
        ...(toolRecords.some((t) => t.name === "offer_callback") || offersCallback(storedText) ? { callbackOffered: true } : {}),
      },
    });
  }

  await db.insert(agentRuns).values({
    tenantId: tenant.id, conversationId: conversation.id,
    inboundMessageId: await discarded() ? null : opts.inboundMessageId ?? null,
    model: `${provider.id}:${provider.model}`,
    toolCalls: toolRecords,
    inputTokens: totalIn, outputTokens: totalOut, cacheReadTokens: 0,
    latencyMs: Date.now() - started,
    costUsd: provider.costUsd({ inputTokens: totalIn, outputTokens: totalOut, cacheReadTokens: 0 }).toFixed(6),
    outcome: verdict.allow ? "replied" : "held",
  });

  // Bookkeeping, after the caller has already been answered.
  void qualifyFromTranscript(conversation.id).catch(() => {});

  yield {
    type: "done",
    fullText: fullText.trim(),
    latencyMs: Date.now() - started,
    firstWordMs,
    provider: provider.id,
    model: provider.model,
  };
}
