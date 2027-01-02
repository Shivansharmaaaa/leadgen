import { addDays } from "date-fns";
import { formatInTimeZone } from "date-fns-tz";
import { calledBy } from "@/server/core/for-whom";
import { executeTool, whoFor, type AgentContext } from "./tools";
import { SPOKEN_TIME } from "@/server/voice/delivery";
import type { ToolCallRecord } from "@/server/db";

/**
 * Is booking in play in this conversation, and if so, what is actually open?
 *
 * Shared by the voice and text pipelines. Told to "ALWAYS call
 * check_availability", the 3B model still made slots up ("2:30 to 4:00 PM")
 * and Gate 2 held the reply, leaving the customer with nothing. So while
 * scheduling is in play the calendar is read before generation and the real
 * slots go into the per-turn context.
 */

type Msg = { direction: string; body: string };

/** A described fault is the start of a job. */
export const FAULT = /\b(not (?:working|cooling|heating)|(?:isn't|is not|won't|will not|doesn't|does not|stopped) (?:working|cooling|heating|running|turning on|turn on|start(?:ing)?|blowing)|broken|leak|smell|noise|no heat|blowing warm)\b/i;

/** The caller says it is urgent, in so many words, or describes something nobody would leave until next week. */
const URGENT = new RegExp([
  String.raw`\b(?:emergency|urgent(?:ly)?|asap|as soon as possible|right away|straight away|immediately|in agony|excruciating|arrested|locked out|stranded)\b`,
  String.raw`\bsevere pain\b`, String.raw`\bknocked[- ]out\b[^.?!]{0,20}\b(?:tooth|teeth)\b|\b(?:tooth|teeth)\b[^.?!]{0,20}\bknocked out\b`, String.raw`\b(?:burst (?:water )?pipes?|pipes? (?:has |have |just )*burst|flooding|flooded|no heat)\b`,
].join("|"), "i");
/** Someone at home a fault with the heating, water or power is dangerous for. */
const VULNERABLE = /\b(?:bab(?:y|ies)|infants?|newborn|toddlers?|kids?|children|elderly|grand(?:ma|pa|mother|father|parents?)|pregnant|sick|disabled|oxygen|freezing|heat ?wave)\b/i;
const HOME_SYSTEM = /\b(?:heat\w*|cool\w*|a\/?c|air con\w*|furnace|boiler|radiators?|hot water|water|pipes?|leak\w*|power|electric\w*)\b/i;
export const isUrgent = (heard: string) => URGENT.test(heard) || (FAULT.test(heard) && HOME_SYSTEM.test(heard) && VULNERABLE.test(heard));

const SCHEDULING = /\b(?:book|schedule|appointment|consult(?:ation)?s?|sessions?|meeting|come out|come round|visit|availability|when can|what times?|slots?|today|tomorrow|tonight|this week|next week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|asap|as soon as|emergency|urgent)\b/i;

/**
 * Asking for work: "I need someone to service my heat pump", then "what have
 * you got?". A verb needs an object ("install my", "fix the"), so "what brands
 * do you install" stays a product question.
 */
const JOB_REQUEST = /\b(?:need|want|get|send|have) (?:someone|somebody|a (?:tech|technician|engineer))\b|\b(?:service|repair|fix|replace|install|check|look at|tune up)\s+(?:my|the|our|a new|a|an)\b|\b(?:tune[- ]?ups?|maintenance|servicing|repairs)\b/i;

/**
 * Asking for a time in words SCHEDULING misses: "when could you fit me in?",
 * "what's the earliest you have?", "any openings?". Anchored to times and
 * slots, so "the earliest model year you service" and "is the next one
 * cheaper?" stay product questions: slots in context made the 3B model answer
 * product questions with appointment times.
 */
export const BOOKING_INTENT = new RegExp([
  String.raw`\bwhen could\b`,
  String.raw`\bfit (?:me|us|him|her|them|it) in\b`,
  String.raw`\b(?:earliest|soonest)\s+(?:available|opening|appointment|slot|time|visit|you(?:'ve| have| can| could| got)?)\b`,
  String.raw`\bnext\s+(?:available|opening|appointment|slot)\b`,
  String.raw`\bany (?:openings|availability|slots|appointments|times)\b`,
  // "Okay, what times do you have?" opened with "Okay" and went to the chat
  // tier, which has no calendar: 4 of ~1,000 replayed turns.
  String.raw`\bwhat (?:times?|days?|slots?|dates?)\s+(?:do|have|are|would|could|can|is)\b`,
  String.raw`\bbook (?:me|us|him|her|them) in\b`,
].join("|"), "i");

/** The agent offered to book: "Would you like me to find you a time?" makes "yes please" a request for times. */
const AGENT_BOOKING_OFFER = /\bset up (?:that|a) visit|\bbook (?:you|a|that)\b|\bfind you a time\b|\bget you (?:booked|in|scheduled)\b/i;

/** Has a time already been put in front of this customer? Only then can they have chosen one. */
export function slotOffered(ordered: Msg[]): boolean {
  // Digits or words: the 3B often says "eleven o'clock in the morning".
  return ordered.some((m) => m.direction === "outbound" && SPOKEN_TIME.test(m.body));
}

export function schedulingInPlay(ordered: Msg[]): boolean {
  const recent = ordered.slice(-4);
  return (
    slotOffered(ordered) ||
    recent.some((m) => SCHEDULING.test(m.body)) ||
    // A described fault is a job: "no heat and a baby in the house" needs a
    // time today, and without the tool the model can only promise vaguely.
    recent.some((m) => m.direction === "inbound" && (FAULT.test(m.body) || JOB_REQUEST.test(m.body) || BOOKING_INTENT.test(m.body))) ||
    // The agent itself offered a visit or a booking.
    ordered.slice(-2).some((m) => m.direction === "outbound" && AGENT_BOOKING_OFFER.test(m.body))
  );
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/**
 * The one day these words name, as yyyy-MM-dd in the business's time zone:
 * today, tomorrow, or the coming weekday. Null for anything else ("next
 * Friday", "the 14th", two days, "it stopped working Monday"), which is left to the model.
 */
export function namedDay(text: string, tz: string, now = new Date()): string | null {
  const t = text.toLowerCase();
  if (/\d|\b(?:next|week|weeks|weekend|month|months|not|after|before|except|can't|cannot|since|last|ago|stopped|broke|started|went|been|was)\b/.test(t)) return null;
  const found = [...new Set(t.match(/\b(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/g) ?? [])];
  if (found.length !== 1) return null;
  const today = Number(formatInTimeZone(now, tz, "i")) - 1, day = WEEKDAYS.indexOf(found[0]);
  const ahead = day >= 0 ? (day - today + 7) % 7 : found[0] === "tomorrow" ? 1 : 0;
  // Counted from noon, so a clock change can't land on the wrong date.
  return formatInTimeZone(addDays(new Date(`${formatInTimeZone(now, tz, "yyyy-MM-dd")}T12:00:00Z`), ahead), "UTC", "yyyy-MM-dd");
}

/** The one part of the day they asked for. Null for none, or for a choice ("morning or afternoon"). */
export function partOfDay(text: string): "morning" | "afternoon" | "evening" | null {
  let t = text.toLowerCase().replace(/[’‘]/g, "'").replace(/\bgood (?:morning|afternoon|evening)\b/g, "");
  // "It broke this morning" is when it happened, unless they are asking to come in.
  if (!/\b(?:any|anything|free|available|come|book|slot|time|appointment|fit|see|can|could)\b/.test(t)) t = t.replace(/\bthis (?:morning|afternoon|evening)\b/g, "");
  if (/\b(?:no|not|but|\w+n't|cannot|except|since)\b|\bi(?:'m)? (?:work|busy)\w* (?:in the )?(?:mornings?|afternoons?|evenings?)\b/.test(t)) return null;
  const said = [
    /\bmornings?\b/.test(t) && "morning",
    /\b(?:afternoons?|after (?:lunch|school))\b/.test(t) && "afternoon",
    /\b(?:evenings?|tonight|after work)\b/.test(t) && "evening",
  ].filter(Boolean);
  return said.length === 1 ? said[0] as "morning" : null;
}

/**
 * Read the calendar for the model. Returns the context note and the tool
 * record (so Gate 2 knows availability was checked), or null when there is
 * nothing usable to say: a tenant with no hours gets no note, not an error.
 */
export async function openSlotsNote(
  ctx: AgentContext,
  /** Start here instead of today, as yyyy-MM-dd. */
  from?: string | null,
  /** Their latest words, for "in the afternoon" and "after school". */
  latest = "",
): Promise<{ note: string; record: ToolCallRecord } | null> {
  const t0 = Date.now();
  const input = { service: "service visit", ...(from ? { from_date: from } : {}), ...(partOfDay(latest) ? { part_of_day: partOfDay(latest) } : {}) };
  const result = await executeTool(ctx, "check_availability", input)
    .catch((e) => ({ ok: false, error: String(e) }));
  const record: ToolCallRecord = { name: "check_availability", input, output: result, ms: Date.now() - t0 };
  if ((result as { ok?: boolean }).ok === false) return null;
  const { people, next } = await whoFor(ctx);
  return {
    record,
    note:
      `# Open slots, checked just now\n${JSON.stringify(result)}\n` +
      "When you offer times, offer two of THESE, by day and time, and no others. If there " +
      "are none, say so and offer a callback." +
      (!people.length ? "" : `\n\n# Who it is for\n${next
        ? `${people.length > 1 ? `The bookings are for ${people.map(calledBy).join(" and ")}. ` : ""}The next booking is for ${calledBy(next)}, and each person needs a booking and a time of their own. ` +
          "The name on file is still the customer's own."
        : `Everyone they asked for is booked: ${people.map(calledBy).join(" and ")}.`}`),
  };
}
