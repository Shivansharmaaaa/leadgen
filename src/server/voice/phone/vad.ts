import { PHONE_RATE } from "./audio";

/** Quiet this long, and the words so far are looked at to decide how much more to wait. */
const PAUSE_MS = 200;
/**
 * Silence that ends the caller's turn when nobody says otherwise (`endAfter`). Short, because a caller who was only
 * pausing is handled: if they carry on before the reply starts, both parts
 * become one turn. Raise it if real callers are cut off mid-thought.
 */
const ENDPOINT_MS = Number(process.env.PHONE_ENDPOINT_MS) || 500;
/** Audio kept from before speech was detected, so the first consonant survives. */
const PREROLL_MS = 300;
/** Someone talking without a pause is answered eventually, and the buffer stays bounded. */
const MAX_UTTERANCE_MS = 30_000;
/** Below this RMS nothing is speech, however quiet the line. */
const MIN_LEVEL = 200;
/** How far back the noise floor looks: long enough to contain a breath. */
const FLOOR_MS = 4000;

export type VadEvent =
  | { type: "start" }
  /** The caller has gone quiet, perhaps only for a breath. Once per silence. */
  | { type: "pause"; pcm: Int16Array }
  /** `silenceMs`: how long the caller had been quiet when the turn was called finished. */
  | { type: "end"; pcm: Int16Array; silenceMs: number };

/**
 * Speech detection by level against an adaptive noise floor: the quietest
 * tenth of the last few seconds. Speech always has gaps, so the floor stays at
 * the line's own noise, and a fan that starts mid-call stops counting as
 * speech once it has run for a few seconds.
 */
export class Vad {
  speaking = false;
  private frames: { pcm: Int16Array; ms: number }[] = [];
  private bufferedMs = 0;
  private voicedMs = 0;
  private silentMs = 0;
  private endpointMs = ENDPOINT_MS;
  private paused = false;
  /** Changes each time the caller is heard, so an answer about an earlier silence can be told apart. */
  silence = 0;
  private levels: { level: number; ms: number }[] = [];
  private levelsMs = 0;

  /** `startMs`: voiced audio needed before it counts as speech; higher while the agent is talking. */
  push(pcm: Int16Array, startMs: number): VadEvent | null {
    const ms = (pcm.length / PHONE_RATE) * 1000;
    const level = Math.sqrt(pcm.reduce((sum, s) => sum + s * s, 0) / (pcm.length || 1));
    this.levels.push({ level, ms });
    this.levelsMs += ms;
    while (this.levelsMs > FLOOR_MS) this.levelsMs -= this.levels.shift()!.ms;
    const sorted = this.levels.map((l) => l.level).sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length / 10)];
    const voiced = level > Math.max(MIN_LEVEL, floor * (this.speaking ? 2 : 3));

    this.frames.push({ pcm, ms });
    this.bufferedMs += ms;

    if (!this.speaking) {
      // Leaks rather than resets: one quiet frame inside a word is not a pause.
      this.voicedMs = Math.max(0, this.voicedMs + (voiced ? ms : -ms));
      while (this.bufferedMs > PREROLL_MS + startMs) this.bufferedMs -= this.frames.shift()!.ms;
      if (this.voicedMs < startMs) return null;
      this.speaking = true;
      this.heard();
      return { type: "start" };
    }

    if (voiced) this.heard(); else this.silentMs += ms;
    const end = this.due();
    if (end || this.paused || this.silentMs < PAUSE_MS) return end;
    this.paused = true;
    return { type: "pause", pcm: this.audio() };
  }

  private heard() {
    this.silentMs = 0;
    this.paused = false;
    this.endpointMs = ENDPOINT_MS;
    this.silence++;
  }

  /** How long this silence has to last. Forgotten once the caller speaks again. */
  endAfter(ms = ENDPOINT_MS) { this.endpointMs = ms; }

  /** The finished turn, if the caller has been quiet long enough. */
  due(): Extract<VadEvent, { type: "end" }> | null {
    return this.speaking && (this.silentMs >= this.endpointMs || this.bufferedMs >= MAX_UTTERANCE_MS) ? this.flush() : null;
  }

  private audio(): Int16Array {
    const pcm = new Int16Array(this.frames.reduce((n, f) => n + f.pcm.length, 0));
    let at = 0;
    for (const f of this.frames) { pcm.set(f.pcm, at); at += f.pcm.length; }
    return pcm;
  }

  /** Whatever the caller had said so far, when the line drops mid-sentence. */
  flush(): Extract<VadEvent, { type: "end" }> | null {
    if (!this.speaking) return null;
    const pcm = this.audio();
    const silenceMs = this.silentMs;
    this.speaking = false;
    this.frames = [];
    this.bufferedMs = this.voicedMs = this.silentMs = 0;
    return { type: "end", pcm, silenceMs };
  }
}
