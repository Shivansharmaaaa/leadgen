/**
 * Topic scope guard.
 *
 * A caller asked "so what model do you want can you tell me" and the agent
 * spent a full generation producing a deflection. Two costs there: tokens on
 * something the business does not want discussed, and seconds of silence for
 * an answer that is always the same.
 *
 * Clearly out-of-scope turns are answered deterministically — no model call,
 * no tokens, no latency — and the answer is a short, natural redirect rather
 * than a refusal. Anything ambiguous goes to the model, because a guard that
 * misfires on a real customer is far worse than one that lets a stray
 * question through.
 */

/** Asked about the assistant itself, its model, vendor, or prompt. */
const META_PATTERNS = [
  /\bwhat (?:ai |language )?model\b/i,
  /\bwhich (?:ai |language )?model\b/i,
  /\b(?:are you|you'?re) (?:chatgpt|gpt|claude|gemini|llama|openai)\b/i,
  /\bwho (?:made|built|created|trained) you\b/i,
  /\b(?:system|your) prompt\b/i,
  /\bwhat (?:are your|were your) instructions\b/i,
  /\bignore (?:your |all |previous )?(?:instructions|rules)\b/i,
  /\bhow (?:do|does) (?:you|this) work\b.*\b(?:ai|model|llm|trained)\b/i,
];

/** General-knowledge or assistant-style requests with no business relevance. */
const OFF_TOPIC_PATTERNS = [
  /\b(?:write|compose|draft) me (?:a|an|some)\b/i,
  /\btell me a (?:joke|story|poem)\b/i,
  /\bwhat(?:'s| is) the (?:capital|population|weather) (?:of|in)\b/i,
  /\b(?:translate|summarise|summarize) (?:this|the following)\b/i,
  /\bwho (?:is|was) the (?:president|prime minister|king|queen)\b/i,
  /\b(?:python|javascript|sql|code|function|algorithm)\b.*\b(?:write|fix|debug|explain)\b/i,
  /\bwhat(?:'s| is) \d+\s*[-+*/x]\s*\d+/i,
  /\b(?:recipe|football|cricket|movies?|songs?|singers?|musicians?|artists?|celebrit(?:y|ies)|hip[- ]?hop|horoscope)\b/i,
  // General advice the business has no standing to give.
  /\bwhat (?:should|do) i (?:wear|eat|watch|read|buy)\b/i,
  /\b(?:recommend|suggest) (?:a|an|some)\b(?!.*\b(?:technician|engineer|time|slot|appointment|service|unit|system|filter)\b)/i,
  /\bwhat(?:'s| is) your (?:opinion|advice) (?:on|about)\b/i,
];

/** Anything that plausibly belongs to a home-services enquiry. */
const IN_SCOPE_PATTERNS = [
  /\b(a\/?c|air con|cooling|heat|heating|furnace|boiler|hvac|thermostat|duct|vent|unit|system|filter)\b/i,
  /\b(book|schedule|appointment|available|availability|come out|visit|slot|time)\b/i,
  /\b(price|cost|quote|charge|fee|estimate|how much|financing|payment)\b/i,
  /\b(broken|not working|repair|fix|install|replace|service|maintenance|leak|noise|smell)\b/i,
  /\b(name|number|phone|email|address|postcode|zip)\b/i,
  /\b(emergency|urgent|today|tomorrow|warranty|guarantee|technician|engineer)\b/i,
  /\b(yes|no|ok|okay|sure|thanks|thank you|please|hello|hi|hey|bye|goodbye)\b/i,
];

export type ScopeVerdict =
  | { inScope: true }
  | { inScope: false; kind: "meta" | "off_topic"; reply: string };

export function screenScope(body: string, businessName: string): ScopeVerdict {
  const text = body.trim();
  if (text.length === 0) return { inScope: true };

  // A short reply inside a live conversation is almost never off-topic.
  if (text.split(/\s+/).length <= 3) return { inScope: true };

  const hasBusinessSignal = IN_SCOPE_PATTERNS.some((re) => re.test(text));

  if (META_PATTERNS.some((re) => re.test(text))) {
    return {
      inScope: false,
      kind: "meta",
      reply:
        `I'm the AI assistant for ${businessName}, so I'll stick to what we do here. ` +
        `What can I help you with today?`,
    };
  }

  // Off-topic only counts when nothing in the message relates to the business,
  // so "my AC is broken, and what's the weather" still reaches the model.
  if (!hasBusinessSignal && OFF_TOPIC_PATTERNS.some((re) => re.test(text))) {
    return {
      inScope: false,
      kind: "off_topic",
      reply:
        `That's outside what I can help with — I'm here for ${businessName}. ` +
        `Is there a job I can help you with?`,
    };
  }

  return { inScope: true };
}

/**
 * An assistant ringing for somebody else, such as Google's calls to ask local
 * firms for prices. It wants a price and a time, won't give the customer's
 * details, and the customer hears about whoever answered it.
 *
 * shortcut: Google doesn't publish what its caller says, so these are the plain
 * ways to say it. Add the real wording once one of its calls is on record.
 */
const AI_CALLER = new RegExp([
  String.raw`\b(?:i'?m|i am|this is|you'?re speaking (?:to|with)) (?:an? |the |google'?s? )?(?:\w+ )?(?:automated|ai|a\.i\.|virtual|digital) (?:\w+ )?(?:system|assistant|agent|caller|service|call)\b`,
  String.raw`\b(?:automated|ai|a\.i\.) (?:system|assistant|agent|service|call)\b.{0,40}\b(?:calling|from google|on behalf)\b`,
  String.raw`\bcalling (?:\w+ )?(?:from google\b.{0,60})?(?:on behalf of|for) (?:an? |one of our )?(?:google )?(?:customer|client|user)s?\b`,
].join("|"), "i");
export const isAiCaller = (said: string): boolean => AI_CALLER.test(said);

/**
 * Work the business says it does not do (knowledge fact "services/Not offered").
 *
 * As one line in a long prompt, a 3B model read past it: asked for a work visa
 * for Australia, a Canadian firm said it could help. So the fact is read here.
 *
 *   decline  the caller asked for that and nothing else: a fixed reply
 *   note     they may be asking for it, among other words: the model is told,
 *            because turning away a real customer is worse than missing one
 */
export type NotOffered = { kind: "decline"; reply: string } | { kind: "note"; note: string };

const words = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean)
  .map((w) => (w.length > 3 ? w.replace(/ies$/, "y").replace(/([^s])s$/, "$1") : w));
const wordSet = (x: string) => new Set(words(x));
/** "U.S." is not the end of a sentence. */
const undotted = (x: string) => x.replace(/’/g, "'").replace(/\bu\.\s?(s|k)\b\.?/gi, "U$1");

/** Words that carry no subject, in a listed item or in a caller's question. */
const LINKING = wordSet("a an the of to for on in at and or with any all some before work service job");
/** With the item itself, all a plain request is made of. Any other word may make it a different job. */
const REQUEST_WORDS = new Set([...LINKING, ...wordSet(
  "i we you me us my our your m re ll d can could would will do does is be there it that this hi hello hey please " +
  "also too just if know tell guys someone somebody something need want like looking look get getting find have " +
  "help offer provide handle cover take fix repair replace install problem issue")]);

/** Only what follows one of these is a request: "my plumber says I need a furnace" is not one for plumbing. */
const ASK = /\b(?:(?:can|could|do|does|would|will) (?:you|your|someone|somebody)|you (?:do|offer|provide|handle)|i(?:'?m| am| would|'?d)? (?:need|want|like|looking)|(?:we )?need|help|looking for)\b/i;
const NEGATED = /\b(?:not|no|never|nothing|without|instead|dont|cant|wont|isnt|doesnt|didnt)\b|n't\b/i;
/** Cut off mid-phrase ("a plumber for my"): what comes next may change the request. */
const UNFINISHED = /\b(?:for|my|our|the|a|an|and|or|to|with|but|in)\W*$/i;

/** The list names an exception ("countries other than Canada"), so what comes before it is not simply refused. */
const EXCEPTION = /\b(?:other than|outside(?: of)?|except(?: for)?|excluding|besides|apart from|unless|but not|without)\b/i;

/** Every country's English name, from the platform, less groups of countries and names that are also people or a US state. */
const COUNTRIES = (() => {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  const key = (x: string) => words(x.replace(/\(.*?\)/g, "")).join(" ");
  const map = new Map<string, string>();
  for (let i = 0; i < 26 * 26; i++) {
    const code = String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26));
    const name = names.of(code);
    if (name && name !== code) map.set(key(name), code);
  }
  for (const [code, also] of Object.entries({
    US: ["usa", "the us", "america", "the states"], GB: ["uk", "britain", "great britain", "england", "scotland", "wales"],
    AE: ["uae", "dubai"], TR: ["turkey"], CZ: ["czech republic"], NL: ["holland"], HK: ["hong kong"],
  })) for (const name of also) map.set(key(name), code);
  for (const name of ["chad", "jordan", "georgia", "jersey", "israel", "european union", "eurozone", "united nation"]) map.delete(name);
  return map;
})();
const COUNTRY = [...COUNTRIES.keys()].sort((a, b) => b.length - a.length).join("|");
const ANY_COUNTRY = new RegExp(`\\b(?:${COUNTRY})\\b`, "g");
const countriesIn = (x: string) => [...words(x).join(" ").matchAll(ANY_COUNTRY)].map((m) => COUNTRIES.get(m[0])!);
/** Where they want to go. "I'm in India" and "from India" are where a customer already is. */
const DESTINATION = new RegExp(`\\b(?:(?:to )?(?:move|relocate|immigrate|emigrate|go) to|to (?:work|study|live) in|for|to) (?:the )?(${COUNTRY})\\b`);
const NOT_A_DESTINATION = /\b(?:from|travel\w*|trips?|fly\w*|back|living|born|citizens?|nationals?|passports?)\b/i;

/** "plumbing, roofing, and X" as items. An "and" inside an item only splits two single words. */
function listed(value: string): { items: string[]; elsewhere: { text: string; home: string[] } | null } {
  const items: string[] = [];
  let elsewhere: { text: string; home: string[] } | null = null;
  for (const part of undotted(value).split(/[;.\n]+/)) {
    const at = part.search(EXCEPTION);
    const pieces = (at < 0 ? part : part.slice(0, at)).split(",").map((x) => x.trim().replace(/^(?:and|or) /i, ""));
    if (at >= 0) {
      const text = `${pieces.pop()} ${part.slice(at).trim()}`;
      const where = part.slice(at).replace(EXCEPTION, "").replace(/\bUS\b/g, "the US");
      const home = countriesIn(where);
      // "Canada and Europe" is more than the countries recognised in it, so it settles nothing.
      const understood = words(words(where).join(" ").replace(ANY_COUNTRY, "")).every((w) => LINKING.has(w));
      if (home.length && understood) elsewhere = { text, home };
    }
    for (const x of pieces) items.push(...(/^\S+ (?:and|or) \S+$/i.test(x) ? x.split(/ (?:and|or) /i) : [x]));
  }
  return { items: items.filter((x) => words(x).some((w) => !LINKING.has(w))), elsewhere };
}

/** A tradesperson asked for by name: "I need a plumber" is a request for plumbing. */
const asTrade = (text: string, item: string, offered: Set<string>) =>
  words(item).filter((w) => /^[a-z]{4,}ing$/.test(w) && !offered.has(`${w.slice(0, -3)}er`)).reduce((t, w) =>
    t.replace(new RegExp(`\\b(need|want|get|find|have|send|looking for)((?: me| us)?) (?:an? |any |some )?${w.slice(0, -3)}ers?\\b`, "gi"), `$1$2 ${w}`), text);

export function readNotOffered(
  body: string,
  facts: { key: string; value: string }[],
  domainTerms: string[] = [],
): NotOffered | null {
  const fact = (key: string) => facts.find((f) => f.key.toLowerCase() === key)?.value ?? "";
  const { items, elsewhere } = listed(fact("not offered"));
  if (!items.length && !elsewhere) return null;

  const offers = fact("offered").replace(/\s*\([^)]*\)/g, "").split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  const offered = wordSet(fact("offered"));
  const text = undotted(body).trim();

  const hits: string[] = [];
  const named = new Set<string>();
  let certain = !UNFINISHED.test(text);

  for (const clause of text.split(/[,.!?;]+|\b(?:but|because|so)\b|\band\b(?= (?:can|could|do|does|would|will|i)\b)/i)) {
    const ask = clause.match(ASK);
    if (!ask || NEGATED.test(clause)) continue;
    const request = clause.slice(ask.index);

    for (const item of items) {
      const wanted = words(item).filter((w) => !LINKING.has(w));
      // "visa applications" is not refused by a firm that offers "visitor visa applications".
      if (offers.some((o) => wanted.every((w) => wordSet(o).has(w)))) continue;
      const heard = wordSet(asTrade(request, item, offered));
      // "Write my statement" for "writing statements"; never for a lone word, or "roof" would be "roofing".
      const verb = (w: string) => wanted.length > 1 && /^[a-z]{4,}ing$/.test(w) && [w.slice(0, -3), `${w.slice(0, -3)}e`].find((v) => heard.has(v));
      const found = wanted.filter((w) => heard.has(w) || verb(w));
      const own = wanted.filter((w) => !offered.has(w));
      const all = found.length === wanted.length;
      if (!all && !(own.some((w) => found.includes(w)) && (found.length > 1 || own.length === 1))) continue;
      hits.push(item);
      if (!all) certain = false;
      for (const w of found) {
        named.add(w);
        const v = verb(w);
        if (v) named.add(v);
        if (w.endsWith("ing")) named.add(`${w.slice(0, -3)}er`);
      }
    }

    const spoken = words(request).join(" ");
    const place = elsewhere && !NOT_A_DESTINATION.test(text) && !countriesIn(text).some((c) => elsewhere.home.includes(c))
      ? spoken.match(DESTINATION) : null;
    if (elsewhere && place) {
      hits.push(elsewhere.text);
      // "A study permit and a visa for Australia": the first may be work they do.
      if (/\b(?:and|or)\b/i.test(text)) certain = false;
      // The business's own words for its work ("work visa") are part of the request, not a second one.
      for (const w of words([place[0], elsewhere.text, fact("offered"), ...domainTerms].join(" "))) named.add(w);
    }
  }
  if (!hits.length) return null;

  const what = [...new Set(hits)].join(" or ");
  if (certain && words(text).every((w) => REQUEST_WORDS.has(w) || named.has(w))) {
    const some = offers.slice(0, 3);
    const list = some.length > 1 ? `${some.slice(0, -1).join(", ")} and ${some.at(-1)}` : some[0];
    return {
      kind: "decline",
      reply: `Sorry, we don't handle ${what}. ` + (list
        ? `We do handle ${list}${offers.length > some.length ? ", among other things" : ""}. Is there something there I can help with?`
        : "Is there something else I can help with?"),
    };
  }
  return {
    kind: "note",
    note: `# Not offered\nThey may be asking for ${what}. This business does NOT do that. If that is what they want, ` +
      "say plainly that it isn't something we do, offer no time or callback for it, and say what we do instead. " +
      "If their problem is work we do, help with that as normal and do not turn them away.",
  };
}

/**
 * Per-conversation budget.
 *
 * Caps how long a single conversation can run before a human takes it. Without
 * one, a caller who keeps talking can run indefinitely at full model cost, and
 * a conversation that has gone twenty turns without booking is one a person
 * should be handling anyway.
 */
export const MAX_AI_TURNS = 20;

export function overBudget(aiTurns: number): boolean {
  return aiTurns >= MAX_AI_TURNS;
}


/**
 * Did the caller just agree to something?
 *
 * Used to turn an offered callback into a real one. Deliberately narrow: a
 * handover that happens on a misread "no" strands the caller, so anything
 * ambiguous is treated as neither and the conversation carries on.
 */
/** "That'd be great", "that would help": agreement in full, not a new request. */
const AGREE_PHRASE = String.raw`that'?d (?:be (?:great|good|lovely|perfect|helpful|brilliant)|help)|that would (?:be (?:great|good|lovely|perfect|helpful|brilliant)|help)`;
const AFFIRMATIVE = new RegExp(String.raw`^(?:yes|yeah|yep|yup|sure|ok|okay|please|please do|that(?:'?s| is) (?:fine|great|good)|go ahead|sounds good|alright|why not|definitely|absolutely|${AGREE_PHRASE})\b`, "i");
const NEGATIVE = /^(?:no|nope|nah|not (?:really|now|yet)|that(?:'?s| is) (?:ok|okay|fine)[, ]*(?:i'?m fine|no thanks)?|don'?t|no thanks|i'?m (?:good|fine|okay))\b/i;

export type Agreement = "yes" | "no" | "unclear";

export function readAgreement(text: string): Agreement {
  const t = text.trim();
  if (!t) return "unclear";

  /**
   * Agreement only when agreeing is ALL they said. "Okay, can someone come out
   * tomorrow?" begins with "okay" but is a new request — reading it as "yes"
   * to an offered callback handed a caller who wanted a visit to a human.
   * Anything beyond the agreement itself goes back to normal handling.
   */
  const rest = t
    .replace(/^(?:yes|yeah|yep|yup|sure|ok|okay|please|alright|no|nope|nah)\b[\s,.!]*/i, "")
    .replace(new RegExp(String.raw`^(?:please|please do|go ahead|that'?s (?:fine|great|good|ok|okay)|sounds good|thanks?(?: you)?|cheers|${AGREE_PHRASE})\b[\s,.!]*`, "i"), "")
    .trim();
  const extra = rest.split(/\s+/).filter(Boolean).length;
  if (extra > 2) return "unclear";

  if (NEGATIVE.test(t)) return "no";
  if (AFFIRMATIVE.test(t)) return "yes";
  return "unclear";
}
