/**
 * Was this visitor sent by an AI assistant?
 *
 * Two hints, both set by the visitor's browser and so untrusted: the page that
 * linked here, and the utm_source tag on the link. Only a yes or no comes out,
 * so the address itself never needs to be kept.
 *
 * Hostnames are compared whole: "evil-chatgpt.com" and "chatgpt.com.evil.com"
 * are not ChatGPT. All but "www.perplexity.ai" are on the public lists Matomo and
 * Snowplow keep.
 * Most visits from the assistants' phone apps carry neither hint, so this
 * undercounts; AI answers inside Google Search look like any other search.
 */
const ASSISTANT_HOSTS = new Set([
  "chatgpt.com", "chat.openai.com",
  "gemini.google.com",
  "claude.ai",
  "perplexity.ai", "www.perplexity.ai",
  "copilot.microsoft.com",
]);
/** ChatGPT tags its links with its hostname. "perplexity" is the one short name on those lists. */
const ASSISTANT_TAGS = new Set([...ASSISTANT_HOSTS, "perplexity"]);

const MAX_CHARS = 2000;

export function fromAiAssistant(hints: { referrer?: unknown; utmSource?: unknown; pageUrl?: unknown }): boolean {
  const referrer = webAddress(hints.referrer);
  if (referrer && ASSISTANT_HOSTS.has(referrer.hostname)) return true;
  const tag = typeof hints.utmSource === "string" ? hints.utmSource : webAddress(hints.pageUrl)?.searchParams.get("utm_source");
  return Boolean(tag) && tag!.length <= MAX_CHARS && ASSISTANT_TAGS.has(tag!.trim().toLowerCase());
}

function webAddress(value: unknown): URL | null {
  if (typeof value !== "string" || value.length > MAX_CHARS) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}
