import type { TenantSettings } from "@/server/db";
import { speak, voiceUp } from "@/server/voice/voices";
import { wavPieces } from "@/server/voice/pcm";
import { encodeUlaw, PHONE_RATE, resample } from "./audio";

/** The speech services the browser demo also uses (api/voice/stt, api/voice/tts). */
const sttUrl = () => process.env.STT_URL ?? "http://127.0.0.1:8789";
const STT_RATE = 16_000;

/** `finished`: 0 to 1, how finished they sound. Only when asked about an `ending`, and only if Smart Turn is installed. */
export type Heard = { text: string; finished?: number };

export async function transcribe(pcm: Int16Array, ending = false): Promise<Heard> {
  const res = await fetch(`${sttUrl()}/transcribe${ending ? "?ending=1" : ""}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: resample(pcm, PHONE_RATE, STT_RATE),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`STT answered ${res.status}`);
  const heard = (await res.json()) as { text?: string; finished?: number };
  return { text: String(heard.text ?? "").trim(), ...(typeof heard.finished === "number" ? { finished: heard.finished } : {}) };
}

/** One sentence as 8 kHz mu-law, in the voice this business chose, in pieces as it is made. */
export async function* synthesize(
  text: string, opts: { voice?: TenantSettings | null; speed?: number; exaggeration?: number; signal?: AbortSignal },
): AsyncGenerator<Buffer> {
  const res = await speak(opts.voice, text, { ...opts, stream: true });
  if (!res.ok || !res.body) throw new Error(`TTS answered ${res.status}`);
  for await (const pcm of wavPieces(res.body, PHONE_RATE)) yield encodeUlaw(pcm);
}

/** Null unless both services answer. A chosen voice whose engine is down gives way to the usual one: a call is never lost over it. */
export async function enginesUp(chosen?: TenantSettings | null): Promise<{ speed: number; voice: TenantSettings | null } | null> {
  const hears = fetch(`${sttUrl()}/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);
  const [theirs, usual, stt] = await Promise.all([chosen ? voiceUp(chosen) : null, voiceUp(null), hears]);
  if (!stt) return null;
  if (chosen && theirs) return { ...theirs, voice: chosen };
  return usual && { ...usual, voice: null };
}
