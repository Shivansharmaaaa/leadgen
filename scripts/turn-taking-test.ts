import {
  classifyInterruption, continuesTurn, endpointDelayMs, halfSpokenDetail, holdReply, isLasting, joinTurn, keepsOpening,
  newVoice, stripEcho, trackVoice, turnEndWaitMs,
} from "../src/app/voice/turn-taking";

/**
 * When the browser voice agent takes its turn, and when it gives it up. The
 * microphone is synthetic: each case plays levels and words on a clock, and
 * asks what /voice asks.
 *
 *   npx tsx scripts/turn-taking-test.ts
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const ROOM = 0.001, SPEECH = 0.05;
/** One worklet message: 128 samples (8 ms) at a given level. */
const frame = (level: number) => Float32Array.from({ length: 128 }, (_, i) => (i % 2 ? level : -level));

/**
 * Plays `level(ms)` and the words Chrome has delivered by each moment, and
 * returns when the turn is taken. `null`: never, within `until`.
 */
function takenAt(o: { level: (ms: number) => number; words: [number, string][]; until?: number; lastAgent?: string }): number | null {
  const v = newVoice();
  let text = "", textAt = 0;
  for (let ms = 0; ms < (o.until ?? 12_000); ms += 8) {
    trackVoice(v, frame(o.level(ms)), ms, false);
    const due = o.words.filter(([at]) => at <= ms).at(-1)?.[1] ?? "";
    if (due !== text) { text = due; textAt = ms; }
    if (turnEndWaitMs({ text, sinceTextMs: ms - textAt, quietMs: ms - v.lastAt, lastAgent: o.lastAgent }) <= 0) return ms;
  }
  return null;
}
/** Speech between each pair of times, with the short dips real speech has. */
const speaking = (...spans: [number, number][]) => (ms: number) =>
  spans.some(([a, b]) => ms >= a && ms < b) && ms % 300 < 240 ? SPEECH : ROOM;
const after = (stop: number, at: number | null) => (at === null ? "never" : `${Math.round(at - stop)}ms after the voice stopped`);

console.log("\nThe turn ends on real silence");
{
  const t = takenAt({ level: speaking([500, 2740]), words: [[1000, "my AC"], [2900, "my AC is blowing warm air"]] });
  check("a complete sentence is taken 400-600ms after the voice stops", t !== null && t - 2740 >= 400 && t - 2740 <= 620, after(2740, t));
}
{
  const t = takenAt({ level: speaking([500, 2740]), words: [[2800, "can you come out tomorrow"]] });
  check("a question is taken 400-600ms after the voice stops", t !== null && t - 2740 >= 400 && t - 2740 <= 620, after(2740, t));
}
{
  const t = takenAt({ level: speaking([500, 5140]), words: [[1500, "my furnace is broken today"], [5300, "my furnace is broken today and the house is cold"]] });
  check("text that stalls mid-sentence is not taken while the voice goes on", t !== null && t > 5140, after(5140, t));
  check("… where text timing alone cut it off", turnEndWaitMs({ text: "my furnace is broken today", sinceTextMs: 1000, quietMs: null }) === 0);
}
{
  const t = takenAt({ level: speaking([500, 2140], [3100, 4540]), words: [[2200, "my AC is broken and"], [4600, "my AC is broken and it smells odd"]] });
  check("a mid-sentence pause after 'and' is waited through", t !== null && t > 4540, after(4540, t));
}
check("'um' waits longer than a finished sentence",
  turnEndWaitMs({ text: "I was wondering um", sinceTextMs: 800, quietMs: 800 }) > 0 &&
  turnEndWaitMs({ text: "I was wondering about prices", sinceTextMs: 800, quietMs: 800 }) === 0);
check("'can you help me with this' is a whole question", turnEndWaitMs({ text: "can you help me with this", sinceTextMs: 500, quietMs: 500 }) === 0);
check("words that arrive after the silence get time to settle", turnEndWaitMs({ text: "my AC is broken", sinceTextMs: 50, quietMs: 900 }) === 200);

console.log("\nHalf a phone number, email or address is not a turn");
check("'my number is 416 555'", halfSpokenDetail("my number is 416 555"));
check("'my number is 416 555 0142' is whole", !halfSpokenDetail("my number is 416 555 0142"));
check("'four one six' after being asked for a number", halfSpokenDetail("four one six", "What's the best number to reach you?"));
check("'it was installed in 2015' is not a phone number", !halfSpokenDetail("it was installed in 2015"));
check("'my email is sam at gmail'", halfSpokenDetail("my email is sam at gmail"));
check("'my email is sam at gmail dot com' is whole", !halfSpokenDetail("my email is sam at gmail dot com"));
check("'can you email me the quote' is not an address", !halfSpokenDetail("can you email me the quote"));
check("'42 Maple' after being asked for the address", halfSpokenDetail("42 Maple", "What's the address?"));
check("'42 Maple Street' is whole", !halfSpokenDetail("42 Maple Street", "What's the address?"));
check("a half number outlasts a second of silence", turnEndWaitMs({ text: "my number is 416 555", sinceTextMs: 1000, quietMs: 1000 }) > 0);

console.log("\nThe microphone meter");
{
  const v = newVoice();
  for (let ms = 0; ms < 1000; ms += 8) trackVoice(v, frame(ROOM), ms, false);
  const floor = v.floor;
  for (let ms = 1000; ms < 3000; ms += 8) trackVoice(v, frame(SPEECH), ms, true);
  check("the agent's own audio is not the caller speaking", v.lastAt === -Infinity);
  check("… and does not raise the noise floor", v.floor === floor);
  trackVoice(v, frame(SPEECH), 3000, false); trackVoice(v, frame(SPEECH), 3008, false); trackVoice(v, frame(SPEECH), 3016, false);
  for (let ms = 3024; ms < 3200; ms += 8) trackVoice(v, frame(ROOM), ms, false);
  check("a click is not speech", v.lastAt === -Infinity);
}
{
  const v = newVoice();
  for (let ms = 0; ms < 1000; ms += 8) trackVoice(v, frame(ROOM), ms, false);
  for (let ms = 1000; ms < 9000; ms += 8) trackVoice(v, frame(0.02), ms, false);
  check("a fan that comes on is absorbed into the floor", 9000 - v.lastAt > 500, `last "voice" ${9000 - v.lastAt}ms before the end`);
}
check("constant noise with no new words cannot hold the turn for ever",
  turnEndWaitMs({ text: "my AC is broken", sinceTextMs: 4900, quietMs: 0 }) > 0 &&
  turnEndWaitMs({ text: "my AC is broken", sinceTextMs: 5000, quietMs: 0 }) === 0);

console.log("\nWithout the microphone, text timing decides");
check("no capture: the old delay", turnEndWaitMs({ text: "my AC is broken", sinceTextMs: 100, quietMs: null }) === endpointDelayMs("my AC is broken") - 100);
check("no capture: one word waits 1800ms", turnEndWaitMs({ text: "yes", sinceTextMs: 0, quietMs: null }) === 1800);
check("a voice too soft for the meter: the old delay too", turnEndWaitMs({ text: "my AC is broken", sinceTextMs: 100, quietMs: 9000 }) === 800);

console.log("\nA caller who carries on is one turn");
check("nothing said yet: joined", continuesTurn({ sinceCommitMs: 900, answered: false, acted: false }));
check("the agent has begun its answer: a new turn", !continuesTurn({ sinceCommitMs: 900, answered: true, acted: false }));
check("long after: a new turn", !continuesTurn({ sinceCommitMs: 6000, answered: false, acted: false }));
check("after book_appointment succeeded: a new turn",
  !continuesTurn({ sinceCommitMs: 900, answered: false, acted: isLasting("book_appointment", true) }));
check("a failed booking, or a calendar read, does not prevent it",
  !isLasting("book_appointment", false) && !isLasting("check_availability", true));
check("the halves read as one sentence",
  joinTurn("I need someone to come out.", "tomorrow morning") === "I need someone to come out tomorrow morning");
check("words Parakeet already supplied are not doubled",
  joinTurn("can you come tomorrow morning", "morning please") === "can you come tomorrow morning please");
check("a late repeat adds nothing", joinTurn("can you come tomorrow morning", "tomorrow morning") === "can you come tomorrow morning");
check("a rewritten whole replaces the first half", joinTurn("my AC is", "my AC is broken") === "my AC is broken");
check("repeated digits are kept", joinTurn("my number is 416 5", "5 5 0142") === "my number is 416 5 5 5 0142");
check("a ready reply waits while the caller is talking again", holdReply({ resumed: true, quietMs: 100, heldMs: 0 }));
check("… but not if they have not resumed, or for ever",
  !holdReply({ resumed: false, quietMs: 100, heldMs: 0 }) && !holdReply({ resumed: true, quietMs: 100, heldMs: 2500 }));

console.log("\nBarge-in, backchannel and answers");
const asking = (leftMs: number) => ({ question: "Would Tuesday or Wednesday suit you?", leftMs });
for (const t of ["wait", "no", "but what does it cost"]) check(`'${t}' takes the floor`, classifyInterruption(t) === "barge_in");
for (const t of ["mm-hmm", "yeah", "yeah yeah okay", "okay got it"]) check(`'${t}' keeps the agent talking`, classifyInterruption(t) === "backchannel");
check("'yes' over the end of the question is the answer", classifyInterruption("yes", asking(300)) === "answer");
check("'Friday' just after the question is the answer", classifyInterruption("Friday", asking(-50)) === "answer");
check("'yeah' early in the question is still a backchannel", classifyInterruption("yeah", asking(3000)) === "backchannel");
check("the question's own last words are not an answer", classifyInterruption("Wednesday", asking(200)) === "ignore");
check("Parakeet may not drop the words spoken over the agent",
  !keepsOpening("no can you do Tuesday", "can you do Tuesday") && keepsOpening("no can you do Tuesday", "No, can you do Tuesday?"));

console.log("\nIts own voice through the speakers");
const LINE = ["Thanks for getting in touch — what's the best time for us to reach you?"];
const OFFER = ["I have Tuesday at 9 or Wednesday at 2.", "Which suits you?"];
for (const [name, got, want] of [
  ["its own opening is dropped", stripEcho("Thanks for getting", LINE), ""],
  ["the caller's words after it are kept", stripEcho("Thanks for getting it can you hear me", LINE), "it can you hear me"],
  ["a sentence arriving in pieces", stripEcho("in touch what's the", LINE, "Thanks for getting"), ""],
  ["one misheard word", stripEcho("thanks for getting it touch what's", LINE), ""],
  ["two sentences running on", stripEcho("which suits you", OFFER), ""],
  ["choosing an offered time is the caller", stripEcho("Tuesday at 9", OFFER), "Tuesday at 9"],
  ["one word may be an answer", stripEcho("yes", ["Yes, we cover that. Shall I book it?"]), "yes"],
  ["an interruption is the caller", stripEcho("wait how much is it", LINE), "wait how much is it"],
  ["nothing said, nothing dropped", stripEcho("hello there", []), "hello there"],
] as const) check(name, got === want, got === want ? "" : `got "${got}"`);

console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
process.exit(failures ? 1 : 0);
