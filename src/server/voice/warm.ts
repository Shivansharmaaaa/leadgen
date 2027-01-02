import { getProvider } from "@/server/agent/providers";
import { KEEP_ALIVE } from "@/server/agent/providers/ollama";

/**
 * Load the local voice model before the caller has said anything. Ollama drops
 * an idle model, and the first answer then waits about ten seconds: each early
 * guess at the caller's words starts the load again. Does nothing for Claude.
 *
 * It has to produce a word: an empty request loads a llama.cpp model, but
 * returns at once without loading an MLX one such as Qwen 3.5.
 */
export async function wakeVoiceModel(): Promise<void> {
  const provider = getProvider("voice");
  if (provider.id !== "ollama") return;
  const r = await fetch(`${process.env.OLLAMA_URL ?? "http://localhost:11434"}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Same num_ctx as the provider (providers/ollama.ts): a different one
    // makes Ollama reload the model on the first real turn.
    body: JSON.stringify({
      model: provider.model, stream: false, think: false, keep_alive: KEEP_ALIVE,
      messages: [{ role: "user", content: "Hi" }], options: { num_ctx: 8192, num_predict: 1 },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`ollama ${r.status}`);
  await r.text();
}
