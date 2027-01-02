/** Phone audio: Twilio's 8 kHz mu-law on one side, 16-bit PCM at any rate on the other. */
export { resample } from "@/server/voice/pcm";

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
