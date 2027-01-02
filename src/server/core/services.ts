/** "groom my dog" is "Dog grooming", and "teeth whitened" is "Teeth whitening". */
const stem = (w: string) => (w.length > 5 ? w.replace(/(?:ing|ed)$/, "") : w);
/** Words in a service's name that say what is done, not what it is done to. */
const DOING = new Set("repair repairs service services servicing installation install replacement replace cleaning detection maintenance inspection application applications and or the a of for with work".split(" ").map((w) => stem(w)));
const fold = (x: string) => x.toLowerCase().replace(/a\/c/g, "ac").replace(/['’]s\b/g, "s").replace(/\bcolor/g, "colour").split(/[^a-z0-9]+/).filter(Boolean).map((w) => stem(w.length > 3 ? w.replace(/ies$/, "y").replace(/([^s])s$/, "$1") : w));

/**
 * The service as this business calls it, whatever its trade. Every word for the
 * thing itself has to be heard: "water heater installation" needs "water
 * heater". The most specific name wins, then the one whose action was named too.
 */
export function offeredService(transcript: string, offered: string[]): string | null {
  const heard = new Set(fold(transcript));
  const hits = offered.flatMap((name) => {
    const words = fold(name.replace(/\([^)]*\)/g, "")), thing = words.filter((w) => !DOING.has(w));
    return thing.length && thing.every((w) => heard.has(w)) ? [{ name, size: thing.length, action: words.filter((w) => DOING.has(w) && heard.has(w)).length }] : [];
  });
  return hits.sort((a, b) => b.size - a.size || b.action - a.action)[0]?.name ?? null;
}

/** The service wanted now: from the latest message that names one, leaving out what they don't want or have had. */
export function wantedService(messages: string[], offered: string[]): string | null {
  for (const said of [...messages].reverse()) {
    const wanted = said.split(/[,.;!?]+|\b(?:but|just|can i|could i)\b/i).filter((c) => !/\b(?:no|not|without|had|last (?:time|week|month|year))\b|n['’]t\b/i.test(c)).join(" . ");
    const name = offeredService(wanted, offered);
    if (name) return name;
  }
  return null;
}
