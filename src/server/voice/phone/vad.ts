import { PHONE_RATE } from "./audio";

/**
 * Silence that ends the caller's turn. Short, because a caller who was only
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
      this.silentMs = 0;
      return { type: "start" };
    }

    this.silentMs = voiced ? 0 : this.silentMs + ms;
    if (this.silentMs < ENDPOINT_MS && this.bufferedMs < MAX_UTTERANCE_MS) return null;
    return this.flush();
  }

  /** Whatever the caller had said so far, when the line drops mid-sentence. */
  flush(): Extract<VadEvent, { type: "end" }> | null {
    if (!this.speaking) return null;
    const pcm = new Int16Array(this.frames.reduce((n, f) => n + f.pcm.length, 0));
    let at = 0;
    for (const f of this.frames) { pcm.set(f.pcm, at); at += f.pcm.length; }
    const silenceMs = this.silentMs;
    this.speaking = false;
    this.frames = [];
    this.bufferedMs = this.voicedMs = this.silentMs = 0;
    return { type: "end", pcm, silenceMs };
  }
}
