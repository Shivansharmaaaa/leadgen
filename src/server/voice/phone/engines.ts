import { encodeUlaw, PHONE_RATE, readWav, resample } from "./audio";

/** The speech services the browser demo also uses (api/voice/stt, api/voice/tts). */
const sttUrl = () => process.env.STT_URL ?? "http://127.0.0.1:8789";
const ttsUrl = () => process.env.TTS_URL ?? "http://127.0.0.1:8787";
const STT_RATE = 16_000;

export async function transcribe(pcm: Int16Array): Promise<string> {
  const res = await fetch(`${sttUrl()}/transcribe`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: resample(pcm, PHONE_RATE, STT_RATE),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`STT answered ${res.status}`);
  return String(((await res.json()) as { text?: string }).text ?? "").trim();
}

/** One sentence as 8 kHz mu-law. */
export async function synthesize(
  text: string, opts: { speed?: number; exaggeration?: number; signal?: AbortSignal },
): Promise<Buffer> {
  const res = await fetch(`${ttsUrl()}/speak`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Undefined keys are left out, so the engine's defaults (and its cached openers) apply.
    body: JSON.stringify({ text, voice: process.env.TTS_VOICE, speed: opts.speed, exaggeration: opts.exaggeration }),
    signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(opts.signal ? [opts.signal] : [])]),
  });
  if (!res.ok) throw new Error(`TTS answered ${res.status}`);
  const { pcm, rate } = readWav(Buffer.from(await res.arrayBuffer()));
  return encodeUlaw(resample(pcm, rate, PHONE_RATE));
}

/** Null unless both services answer. `speed` is the TTS engine's own pace, which a planned rate multiplies. */
export async function enginesUp(): Promise<{ speed: number } | null> {
  const health = async (url: string) => {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return (await res.json()) as { speed?: number };
  };
  try {
    const [tts] = await Promise.all([health(ttsUrl()), health(sttUrl())]);
    return { speed: tts.speed ?? 1 };
  } catch {
    return null;
  }
}
