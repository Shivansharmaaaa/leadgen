/** What the server notes down about a conversation, in words for the owner. The operator also sees the original. */

const quoted = (x: string) => `“${x.trim()}”`;

/** Why a reply was held back. Several reasons are joined with "; ". */
export function whyHeld(reason: string | undefined): string {
  const say = (r: string): string => {
    const price = r.match(/^quoted (\S+?),? (below|above|which)/);
    if (price) return price[2] === "which" ? `It quotes ${price[1]}, which isn't on your price list.` : `It quotes ${price[1]}, which is outside your price range.`;
    if (/^unauthorised promise/.test(r)) return "It makes a promise only you can make.";
    if (/appointment times without/.test(r)) return "It offers times that weren't checked against your calendar.";
    if (/raw tool call/.test(r)) return "Part of it is garbled.";
    if (/do-not-contact/i.test(r)) return "They asked not to be contacted.";
    if (/consent/i.test(r)) return "They haven't agreed to get messages from you first.";
    return "The assistant wasn't sure of it.";
  };
  return [...new Set((reason ?? "").split("; ").map(say))].join(" ");
}

/** Why the assistant handed someone over. The model writes some of these itself, in plain words. */
export function whyHandedOver(reason: string | undefined): string {
  const [, kind, what] = reason?.match(/^(safety|escalation_trigger|sentiment): (.+)$/) ?? [];
  if (kind === "safety") return `May be in danger: ${what}.`;
  if (kind === "sentiment") return "Sounded upset.";
  if (kind) return `Said ${quoted(what)}.`;
  if (!reason || reason === "undefined" || /[_:]/.test(reason)) return "The assistant couldn't help them.";
  if (/accepted a callback/.test(reason)) return "Asked for a call back.";
  if (/AI turns/.test(reason)) return "A long conversation that needed a person.";
  if (/refusal/.test(reason)) return "The assistant couldn't help them.";
  return `${reason[0].toUpperCase()}${reason.slice(1)}${/[.!?]$/.test(reason) ? "" : "."}`;
}
