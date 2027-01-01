/** Phone audio: Twilio's 8 kHz mu-law on one side, 16-bit PCM at any rate on the other. */

export const PHONE_RATE = 8000;
/** 20 ms of 8 kHz mu-law, the frame Twilio sends and expects. */
export const FRAME_BYTES = 160;
/** Silence in mu-law. */
export const ULAW_SILENCE = 0xff;

const BIAS = 0x84;
const CLIP = 32635;

function encodeSample(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  const magnitude = Math.min(Math.abs(sample), CLIP) + BIAS;
  const exponent = 31 - Math.clz32(magnitude) - 7;
  return ~(sign | (exponent << 4) | ((magnitude >> (exponent + 3)) & 0x0f)) & 0xff;
}

const DECODED = Int16Array.from({ length: 256 }, (_, byte) => {
  const u = ~byte & 0xff;
  const magnitude = ((((u & 0x0f) << 3) + BIAS) << ((u >> 4) & 7)) - BIAS;
  return u & 0x80 ? -magnitude : magnitude;
});

export const encodeUlaw = (pcm: Int16Array): Buffer => Buffer.from(Uint8Array.from(pcm, encodeSample));
export const decodeUlaw = (ulaw: Uint8Array): Int16Array => Int16Array.from(ulaw, (b) => DECODED[b]);

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/**
 * Windowed-sinc resampling. The low-pass matters going down: Kokoro speaks at
 * 24 kHz, and dropping samples would fold everything above 4 kHz back into
 * the call as hiss on every "s".
 */
export function resample(pcm: Int16Array, from: number, to: number): Int16Array<ArrayBuffer> {
  if (from === to) return new Int16Array(pcm);
  const g = gcd(from, to);
  const phases = to / g;
  const step = from / g;
  const cutoff = Math.min(1, to / from) * 0.95;
  const half = Math.ceil(12 / cutoff);
  // One kernel per phase: the same few positions between input samples repeat.
  const kernels = Array.from({ length: phases }, (_, phase) => {
    const k = Float64Array.from({ length: half * 2 }, (_, i) => {
      const x = i - half + 1 - phase / phases;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x * cutoff) / (Math.PI * x * cutoff);
      return sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / (half + 1)));
    });
    const sum = k.reduce((a, b) => a + b, 0);
    return k.map((v) => v / sum);
  });

  const out = new Int16Array(Math.floor((pcm.length * to) / from));
  for (let n = 0; n < out.length; n++) {
    const at = n * step;
    const base = Math.floor(at / phases) - half + 1;
    const kernel = kernels[at % phases];
    let sum = 0;
    for (let i = 0; i < kernel.length; i++) sum += (pcm[base + i] ?? 0) * kernel[i];
    out[n] = Math.max(-32768, Math.min(32767, Math.round(sum)));
  }
  return out;
}

/** 16-bit mono WAV, which is what both TTS servers return. */
export function readWav(wav: Buffer): { pcm: Int16Array; rate: number } {
  if (wav.length < 12 || wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") {
    throw new Error("TTS did not return a WAV");
  }
  let rate = 0;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString("latin1", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === "fmt ") {
      if (wav.readUInt16LE(body) !== 1 || wav.readUInt16LE(body + 2) !== 1 || wav.readUInt16LE(body + 14) !== 16) {
        throw new Error("TTS WAV is not 16-bit mono PCM");
      }
      rate = wav.readUInt32LE(body + 4);
    } else if (id === "data" && rate) {
      const samples = Math.floor(Math.min(size, wav.length - body) / 2);
      return { pcm: Int16Array.from({ length: samples }, (_, i) => wav.readInt16LE(body + i * 2)), rate };
    }
    at = body + size + (size % 2);
  }
  throw new Error("TTS WAV has no audio");
}
