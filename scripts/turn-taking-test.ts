import {
  classifyInterruption, continuesTurn, endpointDelayMs, halfSpokenDetail, holdReply, isLasting, joinTurn, keepsOpening,
  newVoice, maybeEcho, stripEcho, trackVoice, turnEndWaitMs,
} from "../src/app/voice/turn-taking";
import { OwnRecogniser, type OwnResultEvent } from "../src/app/voice/own-recogniser";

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
  // The three that reached the agent on 2 January 2027 (A-15).
  ["its filler in the middle of the caller's words", stripEcho("can you hear me Let me check yeah this is looking good now", ["Let me check."]), "can you hear me yeah this is looking good now"],
  ["the middle of its sentence, with the end cut off", stripEcho("you can hear me clear", ["You're saying that the connection is stable and you can hear me clearly."]), ""],
  ["its words, then the caller's", stripEcho("You're saying that you can hear me clearly no no you were hearing my own voice", ["You're saying that the connection is stable and you can hear me clearly."]), "no no you were hearing my own voice"],
  ["a repeated offer is the caller choosing", stripEcho("yeah Wednesday at 2 then", OFFER), "yeah Wednesday at 2 then"],
  ["a few shared words are the caller's", stripEcho("the best time", LINE), "the best time"],
] as const) check(name, got === want, got === want ? "" : `got "${got}"`);

const SAID = ["You're saying that the connection is stable and you can hear me clearly."];
check("the first words of an echo wait for more", maybeEcho("the connection is", SAID) && maybeEcho("the", SAID));
check("… but not the caller's", !maybeEcho("the connection was bad", SAID) && !maybeEcho("wait", SAID) && !maybeEcho("", SAID));
check("… nor a time they choose", !maybeEcho("Tuesday at 9", OFFER) && !maybeEcho("Wednesday", OFFER));

console.log("\nOur own recogniser");
/**
 * Plays levels to the recogniser on a clock. `agent(ms)`: it is audible.
 * `hear`: what the service makes of this much audio, and how long it takes.
 */
async function listen(o: { level: (ms: number) => number; until: number; agent?: (ms: number) => boolean; hear: (seconds: number, call: number) => string | { text: string; finished?: number }; each?: (ms: number, rec: OwnRecogniser) => void; takes?: number }) {
  let now = 0, calls = 0, pending: { at: number; go: () => void }[] = [];
  const events: { at: number; text: string; final: boolean; over: boolean; index: number }[] = [];
  let failed = "", starts = 0, endings = 0;
  const rec = new OwnRecogniser((pcm, ending) => new Promise((ok, no) => {
    if (ending) endings++;
    const call = ++calls;
    pending.push({ at: now + (o.takes ?? 120), go: () => { try { const r = o.hear(pcm.length / 16000, call); ok(typeof r === "string" ? { text: r } : r); } catch (e) { no(e); } } });
  }), () => now);
  rec.onspeechstart = () => { starts++; };
  rec.onfail = (why) => { failed = why; };
  rec.onresult = (e: OwnResultEvent) => {
    const r = e.results[e.resultIndex];
    events.push({ at: now, text: r[0].transcript, final: r.isFinal, over: e.overAgent, index: e.resultIndex });
  };
  for (; now < o.until; now += 8) {
    rec.push(frame(o.level(now)), o.agent?.(now) ?? false);
    o.each?.(now, rec);
    const due = pending.filter((p) => p.at <= now);
    pending = pending.filter((p) => p.at > now);
    for (const p of due) p.go();
    if (due.length) await new Promise((r) => setImmediate(r));
  }
  return { events, calls, failed, starts, endings };
}
{
  const one = await listen({ level: speaking([1000, 3000]), until: 6000, hear: (s) => `${s.toFixed(1)}s` });
  const finals = one.events.filter((e) => e.final);
  check("one sentence is one result, closed once", finals.length === 1 && one.events.at(-1)!.final && new Set(one.events.map((e) => e.index)).size === 1);
  check("words appear while the caller is still talking", one.events.some((e) => e.at < 2200), `first at ${one.events[0]?.at} ms`);
  check("all of it is transcribed soon after they stop", one.events.some((e) => e.at <= 3450 && parseFloat(e.text) >= 2.1), one.events.map((e) => `${e.at}:${e.text}`).join(" "));
  check("the start is not clipped", parseFloat(finals[0].text) >= 2.2, finals[0].text);
  check("quiet costs nothing", (await listen({ level: () => ROOM, until: 5000, hear: () => "x" })).calls === 0);
  check("a click is not speech", (await listen({ level: (ms) => (ms > 1000 && ms < 1040 ? SPEECH : ROOM), until: 3000, hear: () => "x" })).calls === 0);

  const two = await listen({ level: speaking([1000, 2000], [4000, 5000]), until: 8000, hear: () => "words" });
  check("two sentences are two results", two.events.filter((e) => e.final).map((e) => e.index).join() === "0,1");

  const over = await listen({ level: speaking([2000, 3500]), until: 6000, agent: (ms) => ms < 3000, hear: () => "wait how much is it" });
  check("an interruption is heard while the agent talks", over.events.some((e) => e.at < 3000 && e.over), `first at ${over.events[0]?.at} ms`);
  check("… and its last words are still marked as over the agent", over.events.at(-1)!.final && over.events.at(-1)!.over);
  check("speech after the agent is not", (await listen({ level: speaking([4000, 5000]), until: 7000, agent: (ms) => ms < 3000, hear: () => "yes" })).events.every((e) => !e.over));
  check("a scrap of echo starts nothing", (await listen({ level: (ms) => (ms > 1000 && ms < 1130 ? SPEECH : ROOM), until: 3000, agent: () => true, hear: () => "x" })).calls === 0);

  const slow = await listen({ level: speaking([1000, 6000]), until: 9000, hear: () => "words", takes: 1500 });
  check("a slow recogniser is not flooded", slow.calls <= 4, `${slow.calls} requests`);
  check("… and still closes the sentence", slow.events.at(-1)?.final === true);
  check("a cough with no words says nothing", (await listen({ level: speaking([1000, 1400]), until: 4000, hear: () => "" })).events.length === 0);

  const down = (from: number) => (_: number, call: number) => { if (call >= from) throw new Error("down"); return "words"; };
  const dead = await listen({ level: speaking([1000, 4000]), until: 8000, hear: down(1) });
  check("a dead recogniser is reported once it fails three times", dead.failed === "down" && dead.calls === 3);
  const blip = await listen({ level: speaking([1000, 2000]), until: 5000, hear: (_, call) => { if (call === 2) throw new Error("blip"); return "words"; } });
  check("one failure is tried again, and nothing is lost", !blip.failed && blip.events.at(-1)?.final === true);
  const long = await listen({ level: speaking([1000, 32_000]), until: 36_000, hear: () => "words" });
  check("half a minute without a pause is split, not dropped", long.events.filter((e) => e.final).length === 2);
}

console.log("\nHow finished they sound");
{
  const wait = (text: string, quietMs: number, settled: { finished: number | null } | null | undefined, lastAgent = "") =>
    turnEndWaitMs({ text, sinceTextMs: 20, quietMs, lastAgent, settled });
  const SAID = "my furnace is making a loud noise";
  check("sounds finished: answered after 300 ms", wait(SAID, 300, { finished: 0.95 }) === 0 && wait(SAID, 200, { finished: 0.95 }) === 100);
  check("sounds unfinished: given 1.2 s", wait(SAID, 600, { finished: 0.1 }) === 600);
  check("unsure, or nothing to judge it: the words decide", wait(SAID, 300, { finished: 0.5 }) === 250 && wait(SAID, 300, { finished: null }) === 250);
  check("a question that sounds unfinished waits too", wait("can you come", 500, { finished: 0.1 }) === 700);
  check("words that trail off still get longer, even if they sound finished", wait("my furnace is broken and", 300, { finished: 0.95 }) === 600);
  check("half a phone number keeps its two seconds", wait("416 555", 300, { finished: 0.99 }, "What's the best number to reach you?") === 1700);
  check("one word isn't judged by its sound", wait("yes", 300, { finished: 0.99 }) === 400);
  check("the last words are waited for, but not for ever", wait(SAID, 800, null) === 300 && wait(SAID, 1500, null) === 230);
  check("Chrome's late text still gets its quarter second", wait(SAID, 600, undefined) === 230);

  const seen: [number, number | null | undefined][] = [];
  const r = await listen({
    level: speaking([1000, 2000], [2450, 3500]), until: 5500,
    hear: (_, call) => ({ text: `words ${call}`, finished: call / 100 }),
    each: (ms, rec) => { const v = rec.settled === null ? null : rec.settled.finished; if (!seen.length || seen.at(-1)![1] !== v) seen.push([ms, v]); },
  });
  const settledAt = seen.filter(([, v]) => v !== null).map(([ms]) => ms);
  check("judged once per silence, and taken back when they carry on", settledAt.length === 2 && settledAt[0] > 2150 && settledAt[0] < 2450 && seen.some(([ms, v]) => v === null && ms >= 2450 && ms < 2550), JSON.stringify(seen));
  check("only silences are judged, not speech still going on", r.endings === 2 && r.calls > 4, `${r.endings} of ${r.calls}`);
  check("still judged after the sentence closes", seen.at(-1)![1] !== null);

  // The whole path: how long after the voice stops the turn is taken.
  const taken = async (finished?: number) => {
    let at = 0, text = "", textAt = 0;
    const rec = await listen({
      level: speaking([1000, 3000]), until: 6000, hear: () => ({ text: SAID, finished }),
      each: (ms, x) => {
        if (ms > 1700 && !text) { text = SAID; textAt = ms; }
        if (!at && ms > 2990 && turnEndWaitMs({ text, sinceTextMs: ms - textAt, quietMs: ms - 2940, settled: x.settled }) <= 0) at = ms - 2940;
      },
    });
    return rec.failed ? NaN : at;
  };
  const [fast, plain, slow] = [await taken(0.95), await taken(), await taken(0.1)];
  check("finished is quicker than words alone, unfinished slower", fast < plain && plain < slow && fast < 450 && slow >= 1200, `${fast}, ${plain}, ${slow} ms`);
}

console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
process.exit(failures ? 1 : 0);
