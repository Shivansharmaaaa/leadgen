import type { TenantSettings } from "@/server/db";

/**
 * The voices a business can answer with. Two engines serve the same /speak:
 * Kokoro (tts/server.py) and ZONOS3-Mini (tts/zonos/server.py). A voice made
 * from a recording belongs to one business: it is kept in that business's own
 * settings and sent with each line, so no other business can be given it.
 */
const ENGINES = {
  kokoro: () => process.env.TTS_URL ?? "http://127.0.0.1:8787",
  zonos: () => process.env.ZONOS_URL ?? "http://127.0.0.1:8790",
};
export type Engine = keyof typeof ENGINES;
export type VoiceOption = { id: string; label: string; group: string };

const named = (engine: Engine, group: string, names: string) =>
  names.split(" ").map((n): VoiceOption => ({ id: `${engine}:${n}`, label: n.replace(/^[a-z]{2}_/, "").replace(/^./, (c) => c.toUpperCase()), group }));

/** Grouped by how high each measured on a line from a call. */
export const VOICES: VoiceOption[] = [
  ...named("zonos", "Natural, higher", "imogen ananya savannah sravya jett ginevra liesel leonor morgana sakura meilin willow haoran seoyeon"),
  ...named("zonos", "Natural, lower", "arjun lorenzo cillian rupert wolfgang chaitanya thiago thaddeus wyatt ximena gaspard minjun rodrigo"),
  ...named("kokoro", "Our first voices", "af_heart af_bella am_michael"),
];
/** Garbled words in the test line, so the owner is told before choosing. */
export const UNCLEAR = new Set(["zonos:seoyeon", "zonos:rodrigo", "zonos:minjun", "zonos:haoran"]);
export const OWN = "own";
const SIZE = 192;

type Chosen = Pick<TenantSettings, "voice" | "ownVoice">;
/** Which engine speaks, and what to add to the request. Nothing chosen: the engine set up for this server. */
export function speaker(s: Chosen | null | undefined): { engine: Engine; url: string; ask: { voice?: string; speaker?: number[] } } {
  if (s?.voice === OWN && s.ownVoice) return { engine: "zonos", url: ENGINES.zonos(), ask: { speaker: s.ownVoice.speaker } };
  const pick = VOICES.find((v) => v.id === s?.voice);
  const [engine, voice] = (pick?.id.split(":") ?? ["kokoro", process.env.TTS_VOICE]) as [Engine, string | undefined];
  return { engine, url: ENGINES[engine](), ask: { voice } };
}

export async function speak(s: Chosen | null | undefined, text: string, opts: { speed?: number; exaggeration?: number; signal?: AbortSignal; stream?: boolean } = {}): Promise<Response> {
  const { url, ask } = speaker(s);
  return fetch(`${url}/speak`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // `stream`: an engine that can sends the sound as it makes it; the others ignore it and answer with all of it.
    // Undefined keys are left out, so the engine's defaults (and its cached openers) apply.
    body: JSON.stringify({ text, ...ask, speed: opts.speed, exaggeration: opts.exaggeration, stream: opts.stream || undefined }),
    signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(opts.signal ? [opts.signal] : [])]),
  });
}

/** Null when the engine for this voice isn't running. `speed` is its own pace, which a planned rate multiplies. */
export async function voiceUp(s: Chosen | null | undefined): Promise<{ speed: number } | null> {
  try {
    const res = await fetch(`${speaker(s).url}/health`, { signal: AbortSignal.timeout(1000) });
    return res.ok ? { speed: ((await res.json()) as { speed?: number }).speed ?? 1 } : null;
  } catch {
    return null;
  }
}

/** A voice from 10 to 60 seconds of one person talking. The recording itself is not kept. */
export async function voiceFrom(recording: Uint8Array<ArrayBuffer>): Promise<{ speaker: number[] } | { error: string }> {
  try {
    const res = await fetch(`${ENGINES.zonos()}/embed`, { method: "POST", body: recording, signal: AbortSignal.timeout(90_000) });
    if (!res.ok) return { error: res.status === 400 ? await res.text() : "The voice couldn't be made. Try again." };
    const { speaker: made } = (await res.json()) as { speaker?: unknown };
    if (!Array.isArray(made) || made.length !== SIZE || !made.every((n) => typeof n === "number" && Number.isFinite(n))) return { error: "The voice couldn't be made. Try again." };
    return { speaker: made.map((n) => Math.round(n * 1e5) / 1e5) };
  } catch {
    return { error: "Making a voice isn't available right now." };
  }
}
