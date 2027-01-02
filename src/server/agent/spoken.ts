import { SPOKEN_TIME } from "@/server/voice/delivery";

/**
 * Makes what a small model writes sound like somebody on the phone. Told in
 * the prompt not to, it still says the caller's words back ("Your furnace is
 * making a banging noise."), asks three questions at once and writes like a
 * letter, so each sentence is checked on its way out.
 *
 * Never used for safety replies, which are fixed text.
 */

const PLAINER: [RegExp, string][] = [
  [/^(I'm (?:so |very |really )?sorry to hear that) (?:your|you|the|it|there)\b.*$/i, "$1."],
  [/^I (?:can )?(?:completely |totally )?understand\b.*\b(?:concern\w*|frustrat\w*|costs?|price|expens\w*|budget)\b.*$/i, "I hear you."],
  [/^(?:That|This|It) sounds (?:quite |very |really |a bit )?concerning\.$/i, "Oh, that doesn't sound good."],
  [/^However,\s*(\w)/i, "But $1"],
  [/^(?:Additionally|Furthermore|Moreover|In addition),\s*(\w)/i, "$1"],
  [/\bproceed with\b/gi, "go ahead with"],
  [/\bschedule an appointment\b/gi, "book a time"],
  [/\btime slots\b/gi, "times"],
  [/\bassist(ance)?\b/gi, "help"],
  [/\bexperiencing\b/gi, "having"],
  [/\bregarding\b/gi, "about"],
  [/\bat this time\b/gi, "right now"],
  [/\bI(?:'d| would) be happy to\b/gi, "I can"],
  [/\b(Can I) please (?:get|have) your name(?: on file)?\b/gi, "$1 get your name"],
  [/\b(\d{1,2}):00(?=\s?[ap]\.?m\b)/gi, "$1"],
  // Only before another word: "yes, it is." can't be shortened.
  [/\bI am(?= [a-z])/g, "I'm"],
  [/\b(I|we|you|they|it) will(?= [a-z])/gi, "$1'll"],
  [/\b(it|that|there) is(?= [a-z])/gi, "$1's"],
  [/\b(do|does|is|are|did|would|should) not(?= [a-z])/gi, "$1n't"],
  [/\bcannot\b/gi, "can't"],
];

const sentenceCase = (s: string) => s.replace(/^[a-z]/, (c) => c.toUpperCase());
export const plainer = (sentence: string) => sentenceCase(PLAINER.reduce((t, [from, to]) => t.replace(from, to), sentence));

const SAYS_BACK = /^(?:so,?\s+|okay,?\s+|right,?\s+)?(?:just to (?:confirm|clarify)|you(?:'re| are) (?:saying|considering|telling me|asking)|you (?:said|mentioned|want(?:ed)? to know)|(?:it )?sounds like you(?:'re|r)?\b|what i'm hearing)/i;
const FILLING = new Set(("a an the and or but so to of in on at for with from by it it's its is isn't are be been was were am i i'm you you're your we our " +
  "they their this that that's there my me not no yes just still very really like about as if do does did have has had can could would will up out also " +
  "isn't aren't doesn't don't won't all instead especially system working properly currently hi hello okay sure well um uh").split(" "));
const words = (s: string) => s.toLowerCase().replace(/’/g, "'").match(/[a-z']+/g) ?? [];
const content = (s: string) => words(s).map((w) => w.replace(/'s$/, "")).filter((w) => !FILLING.has(w));
const plain = (s: string) => words(s).join(" ");

const ASKS = /^(?:and |but |so |also |hi |hello |hey |ok |okay )*(?:can|could|do|does|did|is|are|was|will|would|should|have|has|am|may|what|what's|whats|when|where|who|why|how|which|any)\b/i;
/** What they told us, without what they asked: an answer uses the question's words and is not them said back. */
const told = (heard: string) => heard.split(/(?<=[.!?,;])\s+|\n+/).filter((c) => c && !/\?["']?\s*$/.test(c) && !ASKS.test(c)).join(" ");
const NEGATIVE = /\b(?:no|not|never|without|stopped|broken?|failed|dead)\b|n['’]t\b/i;

/**
 * The customer's own words said back to them, with nothing added. A time, a
 * price or what we'll do is something added, and so is a yes or a no. Unsure,
 * it is kept: an echo is clumsy, a missing answer is a fault.
 */
export function saysBack(sentence: string, heard: string): boolean {
  if (/^(?:yes|yeah|yep|no|nope|sure|correct|exactly|that's right|unfortunately)\b/i.test(sentence)) return false;
  // A reason or a condition is news, whatever words surround it.
  if (/\b(?:because|due to|unless|until|if|after|before|which means)\b/i.test(sentence)) return false;
  // Worth asking: "Just to confirm, the visit is at your mother's house?"
  if (/^(?:so,?\s+|okay,?\s+)?just to confirm\b.*\?\s*$/i.test(sentence)) return false;
  if (/\d/.test(sentence) || SPOKEN_TIME.test(sentence) || /\b(?:we|we'll|we've|we're|our|i|i'll|i've|i can)\b/i.test(sentence.replace(SAYS_BACK, ""))) return false;
  if (SAYS_BACK.test(sentence)) return true;
  if (/\?\s*$/.test(sentence) || /\bsorry\b/i.test(sentence)) return false;
  sentence = sentence.replace(/^(?:so|okay|right),?\s+/i, "");
  const said = told(heard);
  // "It's covered" answered with "it isn't covered" is news.
  if (NEGATIVE.test(sentence) !== NEGATIVE.test(said)) return false;
  const mine = content(sentence), theirs = new Set(content(said));
  return mine.length >= 3 && mine.filter((w) => theirs.has(w)).length / mine.length >= (/^(?:your|the)\b/i.test(sentence) ? 0.5 : 0.6);
}

const SAY_AGAIN = /\b(?:say (?:that|it) again|repeat|pardon|didn't (?:catch|hear)|what did you say|come again)\b/i;
/** "Again, following up on what we discussed", to somebody who has just rung for the first time. */
const AS_BEFORE = /^(?:again|as (?:we |i )?(?:discussed|mentioned|said))\b|\b(?:our (?:previous|last|earlier) (?:conversation|call|chat)|what we (?:discussed|talked about)|following up)\b/i;
/** Must be heard even after a question. */
const MUST_HEAR = /\b(?:booked|all set|call 911|call 999|leave the)\b/i;

/**
 * One reply, sentence by sentence. `heard` is the caller's last words or two,
 * `before` the agent's last replies. `next()` gives what to say, or null.
 */
export function makeSpoken(heard: string, before: string[]) {
  const earlier = new Set(SAY_AGAIN.test(heard) ? [] : before.flatMap((t) => t.split(/(?<=[.!?])\s+/)).map(plain).filter((t) => t.split(" ").length >= 5));
  const firstTime = before.length === 0;
  let asked = false, spoke = false, held: string | null = null;
  return {
    next(raw: string): string | null {
      const sentence = plainer(raw);
      // A person asks one thing and waits. "Or ten o'clock?" is still the same question.
      if (asked && !MUST_HEAR.test(sentence) && !/^or\b/i.test(sentence)) return null;
      // A tool's name, read out: "available slots from check_availability".
      if (/\b[a-z]+_[a-z]+/i.test(sentence)) return null;
      if (firstTime && AS_BEFORE.test(sentence)) return null;
      if (saysBack(sentence, heard) || earlier.has(plain(sentence))) { held ??= sentence; return null; }
      if (/\?["']?\s*$/.test(sentence)) asked = true;
      spoke = true;
      return sentence;
    },
    /** A tool has run, so what follows is new: the open times after "shall I check?". */
    resume() { asked = false; },
    /** When nothing else was said: better the caller's own words than silence. */
    leftover: () => (spoke ? null : held),
  };
}

const WEEKDAY = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/gi;
const CLOCK = /\b(\d{1,2})(?::(\d{2}))?\s?([ap])\.?\s?m\b/gi;
const OFFERS = /\b(?:slots?|availab\w+|free|how about|hold|offer|either|i can do|come out|we(?:'ve| have)|i(?:'ve| have))\b/i;
/** Opening hours, and a visit they already have, are not offers. */
const NOT_AN_OFFER = /\b(?:hours|we're open|open (?:from|on|until|till|mon|tue|wed|thu|fri|sat|sun|seven|24)|closed?|you down|your (?:visit|appointment|booking)|booked)\b/i;
const days = (s: string) => (s.match(WEEKDAY) ?? []).map((d) => d.toLowerCase());
const clocks = (s: string) => [...s.matchAll(CLOCK)].map((m) => `${Number(m[1])}:${m[2] ?? "00"}${m[3].toLowerCase()}`);

/**
 * A time the agent offers must be in the diary. Told to use the tool's times,
 * a 3B model offered "Tuesday at two thirty" from an example in its prompt
 * when only Saturday was open. `known` is where a time may honestly come from:
 * the open slots, the facts and what was already said. A made-up offer becomes
 * the real one, or an offer to look when the diary wasn't read.
 *
 * shortcut: a spelled-out hour on a real day isn't checked; upgrade by reading it with agent/scheduling.ts.
 */
export function onlyRealTimes(sentence: string, slots: { label: string }[], known: string): string {
  if (!OFFERS.test(sentence) || NOT_AN_OFFER.test(sentence)) return sentence;
  const from = `${known} ${slots.map((s) => s.label).join(" ")}`;
  const realDays = new Set(days(from)), realClocks = new Set(clocks(from));
  if (days(sentence).every((d) => realDays.has(d)) && clocks(sentence).every((c) => realClocks.has(c))) return sentence;
  const [a, b] = slots.map((s) => s.label.replace(/^(\w+)[^,]*,\s*/, "$1 at ").replace(/:00(?= [AP]M)/, ""));
  if (!a) return "Want me to check what times we have?";
  return `I have ${a}${b ? ` or ${b.split(" at ")[0] === a.split(" at ")[0] ? b.split(" at ")[1] : b}` : ""}.`;
}
