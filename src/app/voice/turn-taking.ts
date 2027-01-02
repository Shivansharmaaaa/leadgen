/**
 * Turn-taking: telling a backchannel from a barge-in, and knowing when a
 * caller has actually finished.
 *
 * The 2026 production stack has moved away from "any speech energy means
 * stop" because it is wrong about half the time. People say "mm-hmm" and
 * "right" WHILE you speak to signal keep going — that is a backchannel, and
 * cutting yourself off is the wrong response. "Wait" or a real sentence is a
 * barge-in, where the caller is taking the floor.
 *
 * Treating the two the same is what made the agent cut out whenever someone
 * made a noise of agreement.
 */

/** Short acknowledgements that mean "carry on", not "stop". */
const BACKCHANNEL = new Set([
  "mm", "mmm", "mhm", "mmhm", "mm-hmm", "uh huh", "uhhuh", "aha", "ah", "oh",
  "yeah", "yep", "yup", "yes", "ok", "okay", "right", "sure", "i see", "got it",
  "gotcha", "hmm", "huh", "alright", "cool", "nice", "wow", "really",
]);

/** Words that unambiguously take the floor, however short. */
const HARD_BARGE = /\b(?:wait|stop|hold on|hang on|sorry|actually|no|excuse me|hello|listen)\b/i;

export type FloorAction = "backchannel" | "barge_in" | "ignore" | "answer";

/** How near the end of its question the agent is when "yes" is an answer. */
const ANSWER_OVERLAP_MS = 1200;

/** `asking`: the agent's last clip, when it is a question, and how much of it is left to play. */
export function classifyInterruption(text: string, asking?: { question: string; leftMs: number } | null): FloorAction {
  const t = text.trim().toLowerCase().replace(/[.,!?]/g, "");
  if (!t) return "ignore";

  if (HARD_BARGE.test(t)) return "barge_in";

  const acknowledges = BACKCHANNEL.has(t) ||
    t.replace(/\b(?:i see|got it|uh huh)\b/g, "ok").split(/\s+/).every((w) => BACKCHANNEL.has(w));
  // People answer over the last word of a question. Words that are all in the
  // question itself may be the agent's own voice, so they do not count.
  if (asking && asking.leftMs <= ANSWER_OVERLAP_MS && t.split(/\s+/).length <= 3 &&
      (acknowledges || plainWords(t).some((w) => !plainWords(asking.question).includes(w)))) return "answer";
  if (acknowledges) return "backchannel";

  // One or two words that are not a known backchannel are usually recognition
  // noise picked up from the agent's own audio. Ignore rather than cut off.
  const words = t.split(/\s+/);
  if (words.length <= 1) return "ignore";

  return "barge_in";
}

/**
 * Semantic endpointing.
 *
 * Waiting for silence adds a fixed second to every turn, and the right amount
 * to wait is not fixed at all: "my AC is broken" is finished, "my AC is
 * broken and" plainly is not. So the pause before acting on a guess is set by
 * how complete the sentence sounds.
 */
const TRAILING_INCOMPLETE =
  /\b(?:and|but|or|so|because|if|when|the|a|an|my|your|is|are|was|were|to|for|with|at|on|in|of|from|our|it'?s|that|this|i|i'(?:m|d|ll|ve)|we|they|he|she|dot)$/i;

/** Mid-utterance hesitations — the caller is thinking, not finished. */
const HESITATION = /\b(?:u+m+|u+h+|er|erm|hmm|like|you know|i mean)$/i;

const QUESTION_START = /^(?:what|when|where|who|why|how|can|could|do|does|did|is|are|will|would|should)\b/i;

/** Ends on a listed word and is finished all the same: "can you help me with this", "where are you from". */
const WHOLE_QUESTION =
  /^(?:(?:what|when|where|who|why|how|can|could|do|does|did|is|are|will|would|should)\b.*\b(?:this|that)|(?:what|when|where|who|how)\b.*\b(?:from|for|at|in|on))$/i;

const plainWords = (t: string) => t.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);

const trailsOff = (t: string) =>
  HESITATION.test(t) ||
  (TRAILING_INCOMPLETE.test(t) && !WHOLE_QUESTION.test(t));

const DIGIT_WORD = /^(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)$/i;
const STREET = /\b(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|crescent|cres|boulevard|blvd|way|place|pl|terrace|circle|highway|hwy)\b/i;

/**
 * Part-way through a phone number, email or address. People pause between
 * the groups, and every half sounds as final as the whole. `lastAgent` is
 * what the agent last asked, since "416" alone says nothing.
 */
export function halfSpokenDetail(text: string, lastAgent = ""): boolean {
  const t = text.trim();
  const context = `${lastAgent} ${t}`;

  let digits = 0;
  for (const w of t.split(/[\s().-]+/).filter(Boolean).reverse()) {
    if (/^\+?\d+$/.test(w)) digits += w.replace("+", "").length;
    else if (DIGIT_WORD.test(w)) digits += 1;
    else break;
  }
  const aboutPhone = /\b(?:phone|cell|mobile|number)\b/i.test(context) || /\b(?:call|reach|text) me (?:at|on)\b/i.test(t);
  // With nothing about a phone, six digits or more is still one: a year, a
  // price and a zip code are all shorter.
  if (digits > 0 && digits < 10 && (digits >= 6 || (aboutPhone && digits >= 3))) return true;

  const aboutEmail = /\be-?mail(?: address)?(?: is|'s)\b/i.test(t) || /@/.test(t) ||
    (/\be-?mail\b/i.test(lastAgent) && /\b(?:at|dot)\b/i.test(t));
  if (aboutEmail && !/(?:@|\bat\b).+(?:\.|\bdot\b)\s*[a-z]{2,}$/i.test(t)) return true;

  const aboutAddress = /\baddress\b/i.test(lastAgent) || /\baddress is\b|\bi(?: live|'?m| am) at\b/i.test(t);
  return aboutAddress && !aboutEmail && !STREET.test(t) && /\b\d{1,5}(?:\s+[a-z]+){0,2}$/i.test(t);
}

export function endpointDelayMs(interim: string, lastAgent = ""): number {
  const t = interim.trim();
  if (!t) return Infinity;
  if (halfSpokenDetail(t, lastAgent)) return 2000;

  const words = t.split(/\s+/);
  if (words.length < 3) return Infinity; // too little to guess from

  // Still clearly mid-sentence — give them plenty of room.
  if (trailsOff(t)) return 1600;

  // A question is a strong finish signal: the caller is handing over.
  if (/\?$/.test(t) || QUESTION_START.test(t)) {
    return 450;
  }

  // Ends on a noun-ish word with enough length to be a complete thought.
  // Erring long: being cut off mid-sentence is far more annoying than
  // waiting an extra beat, and the guess costs nothing while it waits.
  if (words.length >= 6) return 700;

  return 900;
}

/**
 * Voice activity from the raw microphone.
 *
 * Chrome's text runs behind the audio, by up to a second or so, so text that
 * has stopped changing does not mean the caller has. The level of the
 * microphone does, measured against a noise floor that follows the room.
 */
export type Voice = {
  /** Background level; 0 until the first frame sets it. */
  floor: number;
  sum: number;
  n: number;
  /** Loud frames in a row. */
  loud: number;
  /** When the caller's voice was last heard, on the caller of trackVoice's clock. */
  lastAt: number;
};

export const newVoice = (): Voice => ({ floor: 0, sum: 0, n: 0, loud: 0, lastAt: -Infinity });

const FRAME = 320; // 20 ms at 16 kHz
/** Levels that depend on the microphone: raise them if a quiet room reads as speech. */
const MIN_VOICE_LEVEL = 0.004;
const VOICE_OVER_FLOOR = 3;
/** A gap shorter than this is between syllables, not the end of speech. */
const VOICE_GAP_MS = 200;

/** Feed captured samples in; `v` is updated in place, since this runs on every audio frame. */
export function trackVoice(v: Voice, samples: ArrayLike<number>, now: number, agentAudible: boolean): void {
  // The capture has no echo cancellation, so this would be the agent's voice:
  // neither the caller speaking nor the level of the room.
  if (agentAudible) { v.sum = v.n = v.loud = 0; return; }
  for (let i = 0; i < samples.length; i++) {
    v.sum += samples[i] * samples[i];
    if (++v.n < FRAME) continue;
    const level = Math.sqrt(v.sum / FRAME);
    v.sum = v.n = 0;
    if (level < 1e-5) { v.loud = 0; continue; } // the device is still opening
    if (v.floor === 0) v.floor = level;

    const isLoud = level > Math.max(MIN_VOICE_LEVEL, v.floor * VOICE_OVER_FLOOR);
    v.loud = isLoud ? v.loud + 1 : 0;
    // Three frames to start, so a click or a knock is not speech.
    if (v.loud >= 3 || (isLoud && now - v.lastAt < VOICE_GAP_MS)) v.lastAt = now;
    // Falls fast and rises slowly: the gaps between words hold it down, while
    // a fan that stays on is absorbed in a few seconds.
    v.floor += (level - v.floor) * (level < v.floor ? 0.2 : isLoud ? 0.002 : 0.02);
  }
}

/** How finished a voice has to sound (Smart Turn, 0 to 1) to shorten the wait, and to lengthen it. */
const SOUNDS_FINISHED = 0.8, SOUNDS_UNFINISHED = 0.3;

/**
 * Real silence wanted after the voice stops, by how finished the words are
 * and, when something has judged it, how finished they sounded.
 */
export function silenceNeededMs(text: string, lastAgent: string, finished: number | null): number {
  const t = text.trim();
  // Each group of a phone number sounds finished, so here only the words count.
  if (halfSpokenDetail(t, lastAgent)) return 2000;
  const done = finished !== null && finished >= SOUNDS_FINISHED;
  if (trailsOff(t)) return done ? 900 : 1600;
  const short = t.split(/\s+/).length < 3;
  const byWords = /\?$/.test(t) || QUESTION_START.test(t) ? 450 : short ? 700 : 550;
  if (finished !== null && finished <= SOUNDS_UNFINISHED) return Math.max(byWords, 1200);
  // Too little sound to judge a word or two by.
  return done && !short ? 300 : byWords;
}

/** Chrome's words trail the voice; give them this long to stop changing. */
const TEXT_SETTLE_MS = 250;
/** Voice this much older than the text it should have produced was missed by the meter. */
const MAX_TEXT_LAG_MS = 1500;
/** Our own recogniser gets this long after the voice stops to deliver the last words. */
const MAX_TRANSCRIBE_MS = 1500;
/** "Voice" that produces no words for this long is a television, not the caller. */
const WORDLESS_VOICE_MS = 5000;

/**
 * How much longer to wait before taking the turn; 0 means the caller has
 * finished. `quietMs` is the time since their voice was last heard, or null
 * when the microphone cannot tell (no capture, or the agent is audible), and
 * then the timing of the text decides, as it did before there was a meter.
 * `settled`: our own recogniser has transcribed everything up to the silence,
 * so there is no later text to wait for. Null while it is still at work, when
 * taking the turn would lose the last words. Absent with Chrome's recogniser.
 */
export function turnEndWaitMs(o: { text: string; sinceTextMs: number; quietMs: number | null; lastAgent?: string; settled?: { finished: number | null } | null }): number {
  if (!o.text.trim()) return Infinity;
  if (o.quietMs === null || o.quietMs > o.sinceTextMs + MAX_TEXT_LAG_MS) {
    const delay = endpointDelayMs(o.text, o.lastAgent);
    return Math.max(0, (Number.isFinite(delay) ? delay : 1800) - o.sinceTextMs);
  }
  if (o.sinceTextMs >= WORDLESS_VOICE_MS) return 0;
  // Long enough, too, that no reply is guessed from half the words.
  const unheard = o.settled === null && o.quietMs < MAX_TRANSCRIBE_MS ? 300 : 0;
  return Math.max(unheard, silenceNeededMs(o.text, o.lastAgent ?? "", o.settled?.finished ?? null) - o.quietMs, o.settled ? 0 : TEXT_SETTLE_MS - o.sinceTextMs);
}

/** Tools whose effect outlives the turn: once one has run, the turn cannot be taken back. */
const LASTING_TOOLS = new Set(["book_appointment", "escalate_to_human", "record_consent"]);
export const isLasting = (tool: string, ok: boolean) => ok && LASTING_TOOLS.has(tool);

const CONTINUE_WINDOW_MS = 4000;

/**
 * Whether new words belong to the turn just taken. They do while the agent
 * has said nothing of substance (an opener or a filler does not count) and
 * has done nothing that cannot be undone.
 */
export function continuesTurn(o: { sinceCommitMs: number; answered: boolean; acted: boolean }): boolean {
  return o.sinceCommitMs <= CONTINUE_WINDOW_MS && !o.answered && !o.acted;
}

/**
 * The two halves of one turn as one text. Chrome often delivers the last
 * words late, after Parakeet already supplied them, so an overlap is kept
 * once; nothing new gives back `before` unchanged.
 */
export function joinTurn(before: string, after: string): string {
  const a = plainWords(before);
  const tokens = after.trim().split(/\s+/).filter((w) => plainWords(w).length > 0);
  const b = tokens.map((w) => plainWords(w).join(""));
  if (a.length > 0 && a.length < b.length && a.every((w, i) => w === b[i])) return after.trim();
  let overlap = Math.min(a.length, b.length);
  // Repeated digits are usually the number itself ("416 5" … "5 5 0142").
  while (overlap > 0 && !b.slice(0, overlap).every((w, i) =>
    w === a[a.length - overlap + i] && !/^\d+$/.test(w) && !DIGIT_WORD.test(w))) overlap--;
  const rest = tokens.slice(overlap).join(" ");
  // Parakeet ends every cut with a full stop; mid-turn it would read as two sentences.
  return rest ? `${before.trim().replace(/[.,]+$/, "")} ${rest}`.trim() : before;
}

/**
 * Whether a ready reply should wait because the caller has started again.
 * Their words take a moment to arrive as text, so it waits a little past the
 * voice too, but not for ever: it may only have been a cough.
 */
export function holdReply(o: { resumed: boolean; quietMs: number; heldMs: number }): boolean {
  return o.resumed && o.quietMs < 600 && o.heldMs < 2500;
}

/**
 * Words spoken over the agent are missing from the Parakeet cut, which starts
 * where the agent stopped. Its version may replace Chrome's only if it still
 * has the opening: losing the "no" from "no, Tuesday" reverses it.
 */
export function keepsOpening(browser: string, heard: string): boolean {
  const first = plainWords(browser)[0];
  return first === undefined || plainWords(heard).slice(0, 2).includes(first);
}

/** What an agent offers and a caller picks by repeating it. */
const PICKED = /^(?:\d.*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|half|quarter|(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|morning|afternoon|evening)$/;
/** Echo cut from the middle of a sentence loses its edges: "clear" for "clearly". */
const sameWord = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/**
 * Words still arriving that so far are only a piece of what the agent said:
 * too short to drop, too likely its own voice to stop it for. Wait for more.
 * A day, a time or a number is a caller choosing, and never waits.
 */
export function maybeEcho(heard: string, said: string[]): boolean {
  const words = plainWords(heard);
  return words.length > 0 && !words.some((w) => PICKED.test(w)) &&
    said.map(plainWords).some((line) => line.some((_, from) => words.every((w, i) => from + i < line.length && sameWord(w, line[from + i]))));
}

/**
 * `heard` without the agent's own words, picked up from the speakers. `said`
 * is what it has been saying, `before` the echo already dropped, so a sentence
 * arriving in pieces is still followed.
 *
 * At the start of `heard`, two words that open a sentence are enough: a caller
 * choosing a time the agent just offered ("Tuesday at nine") begins mid-way.
 * Anywhere else it takes a whole line ("Let me check.") or four words in a
 * row, none of them a day, a time or a number. One word alone is never
 * dropped: "yes" may be the answer.
 */
export function stripEcho(heard: string, said: string[], before = ""): string {
  const tokens = heard.trim().split(/\s+/).filter((w) => plainWords(w).length > 0);
  const own = plainWords(before);
  const all = [...own, ...tokens.map((w) => plainWords(w).join(""))];
  let echoed = 0;
  for (let from = 0; from < said.length; from++) {
    const line = plainWords(said.slice(from).join(" "));
    let n = 0;
    // One misheard word is stepped over if the two after it fit ("in" heard as "it").
    while (n < all.length && n < line.length &&
      (all[n] === line[n] || (n > 0 && n + 2 < all.length && all[n + 1] === line[n + 1] && all[n + 2] === line[n + 2]))) n++;
    echoed = Math.max(echoed, n);
  }
  const rest = tokens.slice(echoed < 2 ? 0 : Math.max(0, echoed - own.length));

  const words = rest.map((w) => plainWords(w).join("")), lines = said.map(plainWords), kept: string[] = [];
  for (let i = 0; i < rest.length;) {
    let run = 0;
    for (const line of lines) for (let from = 0; from < line.length; from++) {
      let n = 0;
      while (i + n < words.length && from + n < line.length && sameWord(words[i + n], line[from + n])) n++;
      const whole = n >= 2 && n === line.length;
      if (n > run && (whole || n >= 4) && !words.slice(i, i + n).some((w) => PICKED.test(w))) run = n;
    }
    if (run) i += run; else kept.push(rest[i++]);
  }
  return kept.join(" ");
}
