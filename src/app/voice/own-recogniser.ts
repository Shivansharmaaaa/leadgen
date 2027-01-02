import { newVoice, trackVoice } from "./turn-taking";

/**
 * Speech recognition from our own microphone stream, with the same events as
 * Chrome's `webkitSpeechRecognition`, so /voice uses either.
 *
 * Chrome's recogniser opens the microphone for itself, without echo
 * cancellation, so the agent heard its own voice and answered it. Here the
 * page captures one stream with cancellation on, and this cuts it into
 * stretches of speech and has each transcribed as it grows.
 */

const RATE = 16_000;
/** Audio kept from before speech was noticed, so the first consonant survives. */
const PREROLL_MS = 300;
/** Voice needed before it counts as speech. More over the agent: what cancellation leaves behind comes in scraps. */
const START_MS = 60, START_OVER_AGENT_MS = 200;
/** Quiet this long, the words so far are transcribed at once: the page may be about to take the turn. */
const SETTLE_MS = 200;
/** Quiet this long closes the stretch. Longer than the page's usual wait, so a turn is normally one stretch. */
const CLOSE_MS = 800;
const MAX_MS = 25_000;
/** Between two looks at speech still going on. Longer when the recogniser is slow. */
const INTERIM_MS = 350;
/** The room carries the agent's voice a little past its end. */
const TAIL_MS = 250;
/** This many failures in a row, and the page goes back to the browser's recogniser. */
const MAX_FAILURES = 3;

type Result = { isFinal: boolean; length: number; 0: { transcript: string; confidence: number } };
/** `overAgent`: the agent was audible during these words, so some may be its own. */
export type OwnResultEvent = { resultIndex: number; results: Result[]; overAgent: boolean };

type Stretch = {
  index: number; frames: Float32Array[]; ms: number; lastVoiceAt: number; overAgent: boolean;
  /** Voice has arrived that no request has covered. */
  dirty: boolean;
  /** Looked at since the caller went quiet. An earlier look can hold every word and still not say they have stopped. */
  judged: boolean; busy: boolean; askedAt: number; text: string; closed: boolean;
};

/** `finished`: 0 to 1, how finished the caller sounds. Absent when nothing can judge it. */
export type Heard = { text: string; finished?: number };

export class OwnRecogniser {
  onresult: ((e: OwnResultEvent) => void) | null = null;
  onspeechstart: (() => void) | null = null;
  /** The recogniser has stopped answering. */
  onfail: ((why: string) => void) | null = null;

  private voice = newVoice();
  private preroll: Float32Array[] = [];
  private prerollMs = 0;
  private voicedMs = 0;
  private agentAt = -Infinity;
  private now = 0;
  private current: Stretch | null = null;
  private next = 0;
  private failures = 0;
  private tookMs = 0;
  private stopped = false;
  /** Every word so far is in the text, and how finished they sounded. Null while there is more to come. */
  private end: { finished: number | null } | null = null;

  /** The caller is quiet and all they said has been transcribed; null until then. */
  get settled(): { finished: number | null } | null { return this.end; }

  /** `transcribe` takes 16 kHz audio and rejects when the recogniser is unavailable. `ending`: the caller has gone quiet. */
  constructor(private transcribe: (pcm: Int16Array, ending: boolean) => Promise<Heard>, private clock: () => number = () => performance.now()) {}

  /** One microphone frame. `agentAudible`: the agent is being played right now. */
  push(frame: Float32Array, agentAudible: boolean): void {
    if (this.stopped) return;
    const now = this.now = this.clock();
    const ms = (frame.length / RATE) * 1000;
    if (agentAudible) this.agentAt = now;
    const overAgent = now - this.agentAt < TAIL_MS;
    trackVoice(this.voice, frame, now, false);
    const voiced = now - this.voice.lastAt < 30;

    const s = this.current;
    if (!s) {
      this.preroll.push(frame);
      this.prerollMs += ms;
      const need = overAgent ? START_OVER_AGENT_MS : START_MS;
      while (this.prerollMs > PREROLL_MS + need) this.prerollMs -= (this.preroll.shift()!.length / RATE) * 1000;
      // Leaks rather than resets: a dip inside a word is not a pause.
      this.voicedMs = Math.max(0, this.voicedMs + (voiced ? ms : -ms));
      if (this.voicedMs < need) return;
      this.current = {
        index: this.next++, frames: this.preroll, ms: this.prerollMs, lastVoiceAt: now, overAgent,
        dirty: true, judged: false, busy: false, askedAt: now, text: "", closed: false,
      };
      this.preroll = [];
      this.prerollMs = this.voicedMs = 0;
      this.end = null;
      this.onspeechstart?.();
      return;
    }

    s.frames.push(frame);
    s.ms += ms;
    if (voiced) { s.lastVoiceAt = now; s.dirty = true; s.judged = false; this.end = null; if (overAgent) s.overAgent = true; }
    this.step(s);
  }

  stop(): void {
    this.stopped = true;
    this.current = null;
  }

  private step(s: Stretch): void {
    const quiet = this.now - s.lastVoiceAt;
    if (!s.closed && (quiet >= CLOSE_MS || s.ms >= MAX_MS)) {
      s.closed = true;
      if (this.current === s) this.current = null;
    }
    if (s.busy) return;
    const ended = s.closed || quiet >= SETTLE_MS;
    const due = ended || this.now - s.askedAt >= Math.max(INTERIM_MS, this.tookMs * 2);
    if ((s.dirty && due) || (ended && !s.judged)) { void this.ask(s); return; }
    if (s.closed && s.text) this.emit(s, true);
  }

  private async ask(s: Stretch): Promise<void> {
    s.busy = true;
    s.dirty = false;
    const t0 = s.askedAt = this.clock();
    const ending = s.judged = s.closed || this.now - s.lastVoiceAt >= SETTLE_MS;
    const pcm = new Int16Array(s.frames.reduce((n, f) => n + f.length, 0));
    let at = 0;
    for (const f of s.frames) for (let i = 0; i < f.length; i++) pcm[at++] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
    try {
      const heard = await this.transcribe(pcm, ending);
      const text = heard.text.trim();
      this.failures = 0;
      if (this.stopped) return;
      this.tookMs = this.clock() - t0;
      // A blank look at words already heard is the recogniser slipping, not the caller taking them back.
      if (ending && !s.dirty && this.next === s.index + 1) this.end = { finished: heard.finished ?? null };
      if (text) { s.text = text; if (!s.closed || s.dirty) this.emit(s, false); }
    } catch (err) {
      if (this.stopped) return;
      // The words are still owed.
      s.dirty = true;
      s.judged = false;
      if (++this.failures >= MAX_FAILURES) { this.stop(); this.onfail?.((err as Error)?.message ?? "error"); return; }
    } finally {
      s.busy = false;
    }
    // A closed stretch gets no more frames to move it along.
    if (s.closed) this.step(s);
  }

  private emit(s: Stretch, isFinal: boolean): void {
    const results: Result[] = [];
    results[s.index] = { isFinal, length: 1, 0: { transcript: s.text, confidence: 1 } };
    this.onresult?.({ resultIndex: s.index, results, overAgent: s.overAgent });
  }
}
