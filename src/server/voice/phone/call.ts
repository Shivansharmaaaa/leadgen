import { eq } from "drizzle-orm";
import { db, calls, type tenants, type TenantSettings } from "@/server/db";
import { prepareTurn, recordInterrupted, type PlannedSentence } from "@/server/voice/turn";
import { decodeUlaw, FRAME_BYTES, ULAW_SILENCE } from "./audio";
import { silenceNeededMs } from "@/app/voice/turn-taking";
import { readAhead } from "@/server/voice/pcm";
import { synthesize, transcribe, type Heard } from "./engines";
import { AGENT_HUNG_UP, openingLine, SAY_AGAIN } from "./link";
import { Vad } from "./vad";

/** Voiced audio that counts as the caller speaking; "no" is about 200 ms. */
const START_MS = 140;
/** Over the agent's voice it takes more, so a cough or a click does not cut a reply off. */
const BARGE_MS = 260;
/** The caller is never kept waiting longer than this for their words to be read. */
const MAX_TRANSCRIBE_MS = 1_500;
/** Quiet on both sides before the agent checks the caller is there, and again before it hangs up. */
const IDLE_MS = 8_000;

/** `ms`: sent so far. `whole`: all of it has been. `cut`: the caller spoke over it, so the rest isn't sent. */
type Line = { text: string; ms: number; startedAt: number; played: boolean; hold: boolean; whole: boolean; cut: boolean };
/** Roughly how long a letter takes to say, for a line whose end hasn't been made yet. */
const MS_PER_LETTER = 65;

type Turn = {
  text: string;
  /** The caller's stored message, or the earlier one this turn still has to replace. */
  inboundId: string | null;
  conversationId: string | null;
  prior: Turn | null;
  /** Aborted when the caller speaks again. */
  abort: AbortController;
  /** Never cut off: a safety reply, an opt-out confirmation. */
  hold: boolean;
  booked: boolean;
  /** Any of it reached the caller's line. */
  sent: boolean;
  /** Sentences still being synthesised. */
  queued: number;
  lines: Line[];
  done: boolean;
  settled: Promise<void>;
  at: { speechEnd: number; endpoint: number; stt: number; sentence: number };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One live phone call over a Twilio media stream. */
export class PhoneCall {
  private vad = new Vad();
  private turn: Turn | null = null;
  /** What was said up to this silence, asked for as soon as it began. Null when that failed. */
  private early: { silence: number; heard: Promise<Heard | null> } | null = null;
  /** The agent's last question: "416" alone doesn't say it is half a phone number. */
  private asking = "";
  /** Everything to say goes through here, in order. */
  private playing: Promise<void> = Promise.resolve();
  /** Sent to Twilio and not yet played, oldest first: Twilio returns each line's mark as it finishes. */
  private unplayed: { mark: string; line: Line }[] = [];
  private marks = 0;
  private idleMs = 0;
  private asked = false;
  private ending = false;
  private closed = false;

  constructor(private o: {
    tenant: typeof tenants.$inferSelect;
    callSid: string;
    streamSid: string;
    from: string;
    /** The TTS engine's default speed. */
    speed: number;
    /** Whose chosen voice to use, or null for the usual one. */
    voice?: TenantSettings | null;
    send: (message: Record<string, unknown>) => void;
    /** Closes the stream; Twilio then goes back to the webhook for what to do next. */
    close: () => void;
  }) {
    // Held: the AI disclosure has to be heard.
    for (const sentence of openingLine(o.tenant).split(/(?<=[.!?])\s+/)) this.say(sentence, { hold: true });
  }

  onAudio(ulaw: Buffer) {
    if (this.closed || this.ending) return;
    const pcm = decodeUlaw(ulaw);
    const event = this.vad.push(pcm, this.unplayed.length ? BARGE_MS : START_MS);
    if (event?.type === "start") this.interrupt();
    if (event?.type === "pause") this.listenForEnd(event.pcm);
    if (event?.type === "end") this.hear(event.pcm, event.silenceMs);

    // Counted in audio rather than by a timer: Twilio sends frames for as long as the call is up.
    const busy = this.vad.speaking || this.unplayed.length > 0 || (this.turn && !finished(this.turn));
    this.idleMs = busy ? 0 : this.idleMs + pcm.length / 8;
    if (this.vad.speaking) this.asked = false;
    if (this.idleMs < IDLE_MS) return;
    this.idleMs = 0;
    if (!this.asked) {
      this.asked = true;
      this.say("Sorry, I didn't catch that. Are you still there?");
    } else {
      this.say(`Thanks for calling ${this.o.tenant.settings?.businessName ?? this.o.tenant.name}. Take care.`);
      this.hangUpAfterSpeaking();
    }
  }

  onMark(name: string) {
    // Cleared audio returns its marks too, but by then it is no longer in the list.
    const at = this.unplayed.findIndex((u) => u.mark === name);
    if (at < 0) return;
    for (const { line } of this.unplayed.splice(0, at + 1)) line.played = true;
    if (this.unplayed[0]) this.unplayed[0].line.startedAt = Date.now();
  }

  /** The caller hung up, or the connection dropped. */
  onClose() {
    if (this.closed) return;
    const last = this.ending ? null : this.vad.flush();
    if (!this.ending) this.interrupt();
    this.closed = true;
    // "I smell gas, I'm leaving", click: still stored, and still alerts the team.
    if (last) {
      this.hear(last.pcm, last.silenceMs);
      this.turn!.abort.abort();
    }
  }

  /** The caller has started speaking: stop the reply, whether it is playing or still being made. */
  private interrupt() {
    const turn = this.turn;
    // A booking just made is always announced before the caller is answered again.
    if (turn && !turn.hold && !finished(turn) && !(turn.booked && !turn.sent)) {
      const heard = heardSoFar(turn);
      turn.abort.abort();
      if (turn.sent) turn.settled = turn.settled.then(() => this.remember(turn, heard));
    }
    if (this.unplayed.length && !this.unplayed.some((u) => u.line.hold)) {
      for (const { line } of this.unplayed) line.cut = true;
      this.unplayed = [];
      this.o.send({ event: "clear", streamSid: this.o.streamSid });
    }
  }

  private async remember(turn: Turn, heard: string) {
    if (!turn.abort.signal.aborted || !turn.inboundId || !turn.conversationId) return;
    await recordInterrupted({
      tenantId: this.o.tenant.id, conversationId: turn.conversationId, inboundId: turn.inboundId,
      heard, booked: turn.booked,
    }).catch((err) => this.log(`could not record an interrupted reply: ${message(err)}`));
  }

  /** The caller has gone quiet: read what they said, and let that decide how long to wait for more. */
  private listenForEnd(pcm: Int16Array) {
    const silence = this.vad.silence;
    const heard = transcribe(pcm, true).catch(() => null);
    this.early = { silence, heard };
    this.vad.endAfter(MAX_TRANSCRIBE_MS);
    void heard.then((h) => {
      // They spoke again, or the turn has ended already.
      if (this.closed || this.ending || this.vad.silence !== silence || !this.vad.speaking) return;
      // Cut off before anything was said back: both parts are one turn.
      const t = this.turn, before = t && t.abort.signal.aborted && !t.sent && !t.booked ? t.text : "";
      // No words, or no answer, and the usual silence applies.
      this.vad.endAfter(h?.text ? silenceNeededMs(`${before} ${h.text}`, this.asking, h.finished ?? null) : undefined);
      const end = this.vad.due();
      if (end) this.hear(end.pcm, end.silenceMs);
    });
  }

  private hear(pcm: Int16Array, silenceMs: number) {
    const early = this.early?.silence === this.vad.silence ? this.early.heard : null;
    this.early = null;
    const endpoint = Date.now();
    const turn: Turn = {
      text: "", inboundId: null, conversationId: null, prior: this.turn, abort: new AbortController(),
      hold: false, booked: false, sent: false, queued: 0, lines: [], done: false, settled: Promise.resolve(),
      at: { speechEnd: endpoint - silenceMs, endpoint, stt: 0, sentence: 0 },
    };
    this.turn = turn;
    turn.settled = this.run(turn, pcm, early).catch((err) => this.fail(err)).finally(() => { turn.done = true; });
  }

  private async run(turn: Turn, pcm: Int16Array, early: Promise<Heard | null> | null) {
    // The earlier turn has to finish first: until it does, a booking may still be on its way.
    const [{ text: heard }] = await Promise.all([Promise.resolve(early).then((h) => h ?? transcribe(pcm)), turn.prior?.settled]);
    turn.at.stt = Date.now();
    const prior = turn.prior;
    turn.prior = null;
    if (this.ending) return;

    const cutOff = Boolean(prior?.abort.signal.aborted);
    // Only pausing: nothing was said back yet, so both parts are one turn.
    const joined = prior && cutOff && !prior.sent && !prior.booked ? prior : null;
    turn.text = [joined?.text, heard].filter(Boolean).join(" ");
    turn.inboundId = joined?.inboundId ?? null;
    if (!turn.text) {
      // A noise cut the reply off: say something rather than leave them in silence.
      if (cutOff) this.say(SAY_AGAIN, { turn });
      return;
    }
    // Still talking: the next turn carries these words, and half a sentence is
    // never acted on ("don't call me…" may end "…before nine"). Unless they hung up.
    if (turn.abort.signal.aborted && !this.closed) return;

    const prepared = await prepareTurn({
      tenant: this.o.tenant, callerId: this.o.from, threadId: this.o.callSid,
      text: turn.text, discard: joined?.inboundId ?? undefined,
      signal: turn.abort.signal,
    });
    turn.inboundId = prepared.inboundId;
    turn.conversationId = prepared.conversationId;
    if (prepared.escalates || prepared.fixed) this.hold(turn);

    let escalated = false;
    let spoke = false;
    if (turn.abort.signal.aborted) return;
    for await (const event of prepared.fixed ?? prepared.events) {
      if (event.type === "tool" && event.name === "book_appointment" && event.ok) {
        turn.booked = true;
        // Interrupted while the booking was going through: it exists now, so they are told.
        if (turn.abort.signal.aborted && !turn.sent) turn.abort = new AbortController();
      }
      if (turn.abort.signal.aborted) {
        // A reply that booked something is run to the end, so it is stored and the next turn knows.
        if (turn.booked) continue;
        return;
      }
      if (event.type === "sentence") {
        turn.at.sentence ||= Date.now();
        spoke = true;
        this.say(event.text, { turn, planned: event, hold: turn.hold });
      }
      // Talk of suicide is escalated too, and the one call never to hang up on.
      if (event.type === "escalated" && !event.crisis) escalated = true;
      if (event.type === "error") this.log(`turn failed: ${event.message}`);
    }
    if (!spoke && !turn.abort.signal.aborted) this.say(SAY_AGAIN, { turn });
    if (escalated) this.hangUpAfterSpeaking();
  }

  /** From here the turn runs to the end, even if the caller spoke while it was being prepared. */
  private hold(turn: Turn) {
    turn.hold = true;
    if (turn.abort.signal.aborted) turn.abort = new AbortController();
  }

  private say(text: string, opts: { turn?: Turn; planned?: PlannedSentence; hold?: boolean } = {}) {
    const { turn, hold = false } = opts;
    if (this.closed) return;
    if (text.includes("?")) this.asking = text;
    // Openers are pre-rendered at the engine's own speed, and another speed would miss them.
    const plan = opts.planned?.opener ? undefined : opts.planned?.delivery;
    const speed = plan && Math.abs(plan.rate - 1) >= 0.03 ? Math.round(this.o.speed * plan.rate * 100) / 100 : undefined;
    const signal = turn?.abort.signal;
    const audio = readAhead(synthesize(text, { voice: this.o.voice, speed, exaggeration: plan?.exaggeration, signal }));
    if (turn) turn.queued++;

    this.playing = this.playing.then(async () => {
      try {
        await audio.first;
        if (this.closed || signal?.aborted) return;
        const line: Line = { text, ms: 0, startedAt: Date.now(), played: false, hold, whole: false, cut: false };
        await this.transmit(line, audio, plan?.pauseBeforeMs ?? 0, plan?.pauseAfterMs ?? 0, () => {
          if (!turn) return;
          if (!turn.sent) this.logLatency(turn);
          turn.sent = true;
          turn.lines.push(line);
        }, signal);
        // Nothing queues behind a held line, so nothing has to be cleared from behind it.
        if (hold) await this.drained();
      } catch (err) {
        if (!signal?.aborted) this.fail(err);
      } finally {
        if (turn) turn.queued--;
      }
    });
  }

  /** Sends a line as it is made, in whole frames, with a mark after the last. */
  private async transmit(
    line: Line, pieces: AsyncIterable<Buffer>, beforeMs: number, afterMs: number, begun: () => void, signal?: AbortSignal,
  ) {
    const { streamSid } = this.o;
    const silence = (ms: number) => Buffer.alloc(ms * 8, ULAW_SILENCE);
    let held = silence(beforeMs);
    let mark = "";
    const send = (audio: Buffer, all: boolean) => {
      held = Buffer.concat([held, audio]);
      for (; held.length >= FRAME_BYTES || (all && held.length); held = held.subarray(FRAME_BYTES)) {
        const frame = Buffer.alloc(FRAME_BYTES, ULAW_SILENCE);
        held.copy(frame, 0, 0, FRAME_BYTES);
        line.ms += FRAME_BYTES / 8;
        this.o.send({ event: "media", streamSid, media: { payload: frame.toString("base64") } });
      }
    };
    try {
      for await (const piece of pieces) {
        // Checked before every piece: the caller may have spoken since the last.
        if (this.closed || line.cut || signal?.aborted) return;
        if (!mark) {
          mark = `line-${++this.marks}`;
          line.startedAt = Date.now();
          this.unplayed.push({ mark, line });
          begun();
        }
        send(piece, false);
      }
      if (mark && !this.closed && !line.cut && !signal?.aborted) send(silence(afterMs), true);
    } finally {
      line.whole = true;
      // Also when it stopped halfway: without its mark it would count as still playing.
      if (mark && !this.closed && !line.cut) this.o.send({ event: "mark", streamSid, mark: { name: mark } });
    }
  }

  /** Until Twilio has played everything, or should have. */
  private async drained() {
    const deadline = Date.now() + this.unplayed.reduce((ms, u) => ms + u.line.ms, 0) + 3_000;
    while (this.unplayed.length && !this.closed && Date.now() < deadline) await sleep(20);
    this.unplayed = [];
  }

  private hangUpAfterSpeaking() {
    this.ending = true;
    this.playing = this.playing.then(async () => {
      await this.drained();
      if (this.closed) return;
      this.closed = true;
      await db.update(calls).set({ outcome: AGENT_HUNG_UP }).where(eq(calls.providerCallId, this.o.callSid))
        .catch((err) => this.log(`could not record the hang-up: ${message(err)}`));
      this.o.close();
    });
  }

  /**
   * Speech recognition, the voice or the database failed. The stream is
   * closed and the webhook carries the call on with Twilio's own speech, once
   * the turn has stored its reply for it to read out.
   */
  private fail(err: unknown) {
    if (this.closed) return;
    this.closed = true;
    this.log(`handing the call back to the webhook: ${message(err)}`);
    void Promise.resolve(this.turn?.settled).finally(() => this.o.close());
  }

  private logLatency({ at }: Turn) {
    const now = Date.now();
    // A line said without the model (SAY_AGAIN) has no sentence time.
    const sentence = at.sentence || at.stt;
    this.log(
      `first audio ${now - at.speechEnd}ms after the caller stopped ` +
      `(endpoint ${at.endpoint - at.speechEnd}, stt ${at.stt - at.endpoint}, sentence ${sentence - at.stt}, tts ${now - sentence})`,
    );
  }

  private log(text: string) {
    console.log(`[phone] ${this.o.callSid} ${text}`);
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Everything the turn had to say has been played. */
const finished = (t: Turn) => t.done && t.queued === 0 && t.lines.every((l) => l.played);

/** What the caller had heard of a reply, to the nearest word: whole lines from marks, the current one by time. */
function heardSoFar(turn: Turn): string {
  return turn.lines.map((line, i) => {
    if (line.played) return line.text;
    if (i > 0 && !turn.lines[i - 1].played) return "";
    const words = line.text.split(" ");
    const ms = line.whole && !line.cut ? line.ms : Math.max(line.ms, line.text.length * MS_PER_LETTER);
    const n = Math.ceil(words.length * Math.min(1, (Date.now() - line.startedAt) / ms));
    return n < words.length ? `${words.slice(0, Math.max(1, n)).join(" ")}…` : line.text;
  }).filter(Boolean).join(" ");
}
