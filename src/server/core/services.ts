/** "groom my dog" is "Dog grooming", and "teeth whitened" is "Teeth whitening". */
const stem = (w: string) => (w.length > 5 ? w.replace(/(?:ing|ed)$/, "") : w);
/** Words in a service's name that say what is done, not what it is done to. */
const DOING = new Set("repair repairs service services servicing installation install replacement replace cleaning detection maintenance inspection application applications and or the a of for with work".split(" ").map((w) => stem(w)));
const fold = (x: string) => x.toLowerCase().replace(/a\/c/g, "ac").split(/[^a-z0-9]+/).filter(Boolean).map((w) => stem(w.length > 3 ? w.replace(/ies$/, "y").replace(/([^s])s$/, "$1") : w));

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
