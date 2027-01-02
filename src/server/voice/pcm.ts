/**
 * Speech as 16-bit samples, whole or as it arrives. Used by the phone line and
 * by the voice page, so nothing here needs Node.
 */

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/**
 * Windowed-sinc resampling. The low-pass matters going down: Kokoro speaks at
 * 24 kHz, and dropping samples would fold everything above 4 kHz back into
 * the call as hiss on every "s".
 *
 * Takes the sound in pieces of any size and gives the same samples as all at
 * once: each piece waits for the few that follow it, so no seam is heard.
 */
export class Resampler {
  private held = new Int16Array(0);
  /** Where `held` begins, and how much has come in and gone out, in samples. */
  private from = 0;
  private taken = 0;
  private made = 0;
  private readonly phases: number;
  private readonly step: number;
  private readonly half: number;
  private readonly kernels: Float64Array[];

  constructor(from: number, to: number) {
    const g = gcd(from, to);
    const phases = (this.phases = to / g);
    this.step = from / g;
    const cutoff = Math.min(1, to / from) * 0.95;
    const half = (this.half = from === to ? 0 : Math.ceil(12 / cutoff));
    // One kernel per phase: the same few positions between input samples repeat.
    this.kernels = from === to ? [] : Array.from({ length: phases }, (_, phase) => {
      const k = Float64Array.from({ length: half * 2 }, (_, i) => {
        const x = i - half + 1 - phase / phases;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x * cutoff) / (Math.PI * x * cutoff);
        return sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / (half + 1)));
      });
      const sum = k.reduce((a, b) => a + b, 0);
      return k.map((v) => v / sum);
    });
  }

  push(pcm: Int16Array): Int16Array<ArrayBuffer> {
    if (!this.half) return new Int16Array(pcm);
    const held = new Int16Array(this.held.length + pcm.length);
    held.set(this.held); held.set(pcm, this.held.length);
    this.held = held;
    this.taken += pcm.length;
    // The last sample whose whole kernel is here.
    return this.make(Math.floor(((this.taken - this.half) * this.phases - 1) / this.step) + 1);
  }

  /** The end: what was waiting for more, as if silence followed. */
  flush(): Int16Array<ArrayBuffer> {
    return this.half ? this.make(Math.floor((this.taken * this.phases) / this.step)) : new Int16Array(0);
  }

  private make(until: number): Int16Array<ArrayBuffer> {
    const out = new Int16Array(Math.max(0, until - this.made));
    for (let n = 0; n < out.length; n++) {
      const at = (this.made + n) * this.step;
      const base = Math.floor(at / this.phases) - this.half + 1 - this.from;
      const kernel = this.kernels[at % this.phases];
      let sum = 0;
      for (let i = 0; i < kernel.length; i++) sum += (this.held[base + i] ?? 0) * kernel[i];
      out[n] = Math.max(-32768, Math.min(32767, Math.round(sum)));
    }
    this.made += out.length;
    const done = Math.min(this.held.length, Math.max(0, Math.floor((this.made * this.step) / this.phases) - this.half + 1 - this.from));
    this.held = this.held.slice(done);
    this.from += done;
    return out;
  }
}

export function resample(pcm: Int16Array, from: number, to: number): Int16Array<ArrayBuffer> {
  const r = new Resampler(from, to);
  const body = r.push(pcm), tail = r.flush();
  if (!tail.length) return body;
  const out = new Int16Array(body.length + tail.length);
  out.set(body); out.set(tail, body.length);
  return out;
}

const join = (a: Uint8Array, b: Uint8Array) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
const tag = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

/** Where the sound in a WAV begins, or null when more of it has to arrive first. */
function wavStart(b: Uint8Array): { at: number; rate: number; size: number } | null {
  if (b.length < 12) return null;
  if (tag(b, 0) !== "RIFF" || tag(b, 8) !== "WAVE") throw new Error("TTS did not return a WAV");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let rate = 0;
  for (let at = 12; at + 8 <= b.length;) {
    const size = v.getUint32(at + 4, true), body = at + 8;
    if (tag(b, at) === "fmt ") {
      if (body + 16 > b.length) return null;
      if (v.getUint16(body, true) !== 1 || v.getUint16(body + 2, true) !== 1 || v.getUint16(body + 14, true) !== 16) {
        throw new Error("TTS WAV is not 16-bit mono PCM");
      }
      rate = v.getUint32(body + 4, true);
    } else if (tag(b, at) === "data" && rate) {
      // All ones: made as it is sent, so nobody knew how long it would be.
      return { at: body, rate, size: size === 0xffffffff ? Infinity : size };
    }
    at = body + size + (size % 2);
  }
  return null;
}

/** The sound in a 16-bit mono WAV as it arrives, at the rate wanted. Every TTS server answers with one, whole or in pieces. */
export async function* wavPieces(body: ReadableStream<Uint8Array>, to: number): AsyncGenerator<Int16Array<ArrayBuffer>> {
  const reader = body.getReader();
  let held: Uint8Array = new Uint8Array(0), left = -1, resampler: Resampler | null = null;
  try {
    while (left !== 0) {
      const { done, value } = await reader.read();
      if (done) break;
      held = held.length ? join(held, value) : value;
      if (!resampler) {
        const start = wavStart(held);
        if (!start) continue;
        resampler = new Resampler(start.rate, to);
        held = held.subarray(start.at);
        left = start.size;
      }
      // A piece can end halfway through a sample.
      const bytes = Math.min(held.length, left) & ~1;
      const v = new DataView(held.buffer, held.byteOffset, held.byteLength);
      const pcm = Int16Array.from({ length: bytes / 2 }, (_, i) => v.getInt16(i * 2, true));
      held = held.subarray(bytes);
      left = left - bytes < 2 ? 0 : left - bytes;
      const out = resampler.push(pcm);
      if (out.length) yield out;
    }
    if (!resampler) throw new Error("TTS WAV has no audio");
    const tail = resampler.flush();
    if (tail.length) yield tail;
  } finally {
    // Stopped early: the service should stop making it, too.
    void reader.cancel().catch(() => {});
  }
}

/**
 * Starts reading now, whoever is ready to listen or not: the next sentence is
 * made while this one plays.
 */
export function readAhead<T>(source: AsyncIterable<T>): AsyncIterable<T> & { first: Promise<void> } {
  const ready: T[] = [];
  let ended = false, failed: unknown = null, wake = () => {}, started = () => {};
  const first = new Promise<void>((r) => { started = r; });
  void (async () => {
    try { for await (const piece of source) { ready.push(piece); started(); wake(); } } catch (err) { failed = err ?? new Error("speech failed"); }
    ended = true; started(); wake();
  })();
  return {
    first,
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (ready.length) yield ready.shift()!;
        else if (failed) throw failed;
        else if (ended) return;
        else await new Promise<void>((r) => { wake = r; });
      }
    },
  };
}
