/**
 * Keeps guesses at the cause, and repairs to try at home, out of spoken replies.
 *
 * Told "my furnace is making a banging noise", the model blamed "the ignition
 * system or a heat exchanger". Nobody can know that by phone, and a caller who
 * acts on it may open a furnace. A sentence is only touched when it both
 * guesses (or instructs) and names a part the caller didn't: "the technician
 * will check the burners" and "it could be Tuesday" are left alone. What
 * follows the guess ("…, so let's get someone out") is still said.
 *
 * shortcut: the parts are those of home trades. Add another trade's words when
 * one of its calls shows the same fault.
 */

export const NO_GUESS = "I can't tell what's causing that over the phone, so someone would need to take a look.";
export const NO_DIY = "That's best left to someone who can look at it in person.";

const PART = new RegExp(String.raw`\b(?:heat exchanger|ignition|igni?t[eo]r|burner|pilot light|thermocouple|flame sensor|sensor|gas valve|valve|blower|inducer|motor|fan(?: blade| belt)?|` +
  String.raw`bearing|belt|compressor|condenser|evaporator|coil|refrigerant|freon|coolant|capacitor|contactor|relay|(?:limit|pressure|float) switch|circuit board|control board|` +
  String.raw`breaker|fuse|wiring|heating element|element|anode rod|thermostat|(?:air )?filter|duct|drain line|drain pan|(?:condensate|circulat\w+|sump|water) pump|sediment|` +
  String.raw`flapper|gasket|wax ring|tree roots?|clog|blockage|(?:loose|worn|cracked|faulty|failing|damaged) (?:\w+ )?(?:part|component|connection|fitting|seal|pipe)|` +
  String.raw`(?:mechanical|electrical) (?:issue|problem|fault|failure))s?\b(?! (?:replacement|repair|change|check|cleaning|inspection|service|install\w*))`, "gi");

/** Words that make what follows a guess at the cause. */
const FRAME = new RegExp([
  String.raw`\b(?:could|might|may|must|can) (?:\w+ ){0,2}?(?:be|have|mean|come from|point to|indicate|involve|suggest)\b` +
    String.raw`(?! (?:able|to|us|our|someone|covered|included|available|waived|eligible|(?:an? |any |some )?(?:\w+ )?(?:charge|fee|cost|technician|tech|engineer)))`,
  String.raw`\b(?:sounds?|looks?|seems?)(?: \w+)? like\b`,
  String.raw`\b(?:caused by|due to|a sign of|points? to|comes? from|coming from|indicates?)\b`,
  String.raw`\b(?:usually|often|typically|normally|generally|likely|probably|maybe|perhaps|possibly) (?:means?|when|because|an?|the|your)\b`,
  String.raw`\b(?:it|that|this|there)(?:'s| is)(?= (?:\w+ ){0,4}$)`,
].join("|"), "gi");
/** Before the words above, these make it what the team does, not what is wrong. */
const ACTOR = /\b(?:we|i|they|he|she|technician|tech|engineer|plumber|electrician|someone|somebody|team|colleague)(?:'ll| will)? $/i;
const DEFERRED = /\b(?:whether|if)(?: \w+){0,2} $/i;

const REPAIR = "(?:check|inspect|reset|replac|clean|chang|tighten|remov|open|relight|flip|clear|unclog|lubricat|adjust|flush|bleed|swap)";
const DIY = new RegExp(String.raw`(?:^(?:(?:okay|ok|first|then|now|please|just|so|and|try|also|meanwhile|in the meantime)\b,? (?:to )?)*${REPAIR}e?\b` +
  String.raw`|\b(?:you (?:can|could|should|might|may|need|want)|have you tried|try|i'd (?:suggest|recommend)|make sure(?: you)?|go ahead and|it's worth)` +
  String.raw` (?:(?:try|also|just|first|simply|safely|quickly|always|to|want|need) ){0,3}${REPAIR}(?:e|ing|ting|ping)?\b)`, "i");

/** A hazard, or making one safe, is never cut. */
const HAZARD = /\b(?:gas (?:leak|smell)|smell(?:s|ing)? (?:of |like )?gas|carbon monoxide|on fire|fire (?:hazard|department)|danger\w*|hazard\w*|unsafe|911|999|leave the (?:house|home|building)|evacuate|(?:turn|shut|switch) (?:\w+ ){0,3}off)\b/i;
/** The useful end of a sentence that began with a guess. */
const REST = /(?:,|;|\s[-–]|\s?—)\s*(?:(?:so|but|and)\s+)?((?:let's|let me|we|i|our|a (?:technician|tech)|someone|would you|do you|does|shall|can we|how about)\b.*)$/i;
/** With no such end, a sentence carrying a time or a price is kept whole. */
const OFFER = /\d|\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|tonight|o'clock|dollars|pounds)\b/i;

/** `heard`: everything the caller has said. Naming a part back to them is not a guess. */
export function withoutDiagnosis(sentence: string, heard: string): string {
  const s = sentence.replace(/[’‘]/g, "'");
  if (HAZARD.test(s)) return sentence;
  const said = heard.toLowerCase();
  const parts = [...s.matchAll(PART)];
  const fresh = parts.filter((p) => !said.includes(p[0].toLowerCase().replace(/s$/, "")));

  const guess = fresh.some((p) => [...s.slice(0, p.index).matchAll(FRAME)].some((f) => {
    const before = s.slice(0, f.index);
    // "You can have the filter checked" is an offer; "you might have a bad igniter" is a guess.
    return !ACTOR.test(before) && !DEFERRED.test(before) && !(/^can\b/i.test(f[0]) && /\byou $/i.test(before));
  }));
  // A filter the caller asked about is upkeep; any other part is a repair, whoever named it.
  const diy = DIY.exec(s);
  const repair = diy && parts.some((p) => p.index > diy.index && (fresh.includes(p) || !/filter|thermostat/i.test(p[0])));
  if (!guess && !repair) return sentence;

  const rest = s.match(REST)?.[1];
  if (!rest && OFFER.test(s)) return sentence;
  const line = guess ? NO_GUESS : NO_DIY;
  if (!rest) return line;
  const kept = withoutDiagnosis(rest, heard);
  return [NO_GUESS, NO_DIY].some((l) => kept.startsWith(l)) ? line : `${line} ${kept[0].toUpperCase()}${kept.slice(1)}`;
}
