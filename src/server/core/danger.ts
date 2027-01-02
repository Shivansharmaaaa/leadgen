/**
 * Danger to life, in any field: a dentist's caller, a groomer's, a shop's.
 * Found by rule, before the model, because a fixed reply at once beats a good
 * one in four seconds. Each rule has its own list of what it is not, since an
 * ordinary caller given a safety speech is also handed over.
 *
 * shortcut: word lists always have gaps (see scripts/call-probe.ts). When a
 * model can be relied on for it, have it check what these don't catch.
 */
export type Danger = "gas" | "fire" | "electric" | "medical" | "animal" | "threat";
type Rule = { danger: Danger; is: RegExp; /** Read against the whole sentence. */ not?: RegExp };
const any = (...parts: string[]) => new RegExp(parts.join("|"), "i");

const WHO = "(?:i|he|she|they|it|someone|somebody|(?:my|our|the|a|her|his)\\s+(?:\\w+\\s+)?(?:husband|wife|partner|boyfriend|girlfriend|fianc[eé]e?|son|daughter|baby|toddler|child|kid|boy|girl|dad|father|mum|mom|mother|nan|gran|grandma|grandad|grandpa|grandmother|grandfather|brother|sister|friend|neighbou?r|customer|colleague|dog|cat|puppy|pup|kitten|rabbit|horse|pony|pet|bird|hamster))";
const PET = /\b(?:dog|cat|puppy|pup|kitten|pet|rabbit|hamster|bird|parrot|horse|pony|guinea pig)(?:'s|s)?\b/i;
/** A course, a lesson, a history: the subject, not what is happening. */
const AS_A_SUBJECT = /\b(?:class(?:es)?|courses?|lessons?|training|teach|cpr|first aid|yoga|diving|physio|people (?:who|with)|sometimes|in (?:january|february|march|april|may|june|july|august|september|october|november|december)|last (?:year|month|week)|years? ago|months? ago)\b/i;

const RULES: Rule[] = [
  {
    danger: "gas",
    is: any(
      String.raw`\bsmell(?:s|ing|ed)?\b[^.?!,]{0,24}\bgas\b`, String.raw`\bgas(?:sy)? (?:smell|odou?r)\b`, String.raw`\b(?:smell|odou?r|stink|whiff) of gas\b`, String.raw`\brotten eggs?\b`,
      String.raw`\bgas(?: is| was)? leak(?:ing|s)?\b`, String.raw`\bleak(?:ing|s)? (?:some )?gas\b`, String.raw`\bleak in (?:the|my|our) gas\b`, String.raw`\b(?:hit|cut|burst|broke|damaged) (?:a|the|my|our) gas (?:line|pipe|main)\b`,
      String.raw`\b(?:carbon monoxide|co2?|c\.o\.)\b[^.?!]{0,20}\b(?:alarm|detector|monitor)\b[^.?!]{0,24}\b(?:going off|went off|goes off|beep\w*|sound(?:ing|ed)|ringing|chirping|screaming)\b`,
      String.raw`\balarm(?: is| keeps|'s)? going off\b[^.?!]{0,60}\b(?:headaches?|dizzy|sick)\b|\b(?:headaches?|dizzy|sick)\b[^.?!]{0,60}\balarm(?: is| keeps|'s)? going off\b`,
    ),
    not: any(
      String.raw`\b(?:no|not|don't have|haven't got|isn't|without) (?:a |any )?(?:gas|smell)`, String.raw`\b(?:do|does) you\b[^.?!]{0,24}\bgas leaks?\b`, String.raw`\bhow much\b`, String.raw`\bgas leak (?:repairs?|detection|tests?)\b`,
      String.raw`\bgas leak (?:last|a (?:year|month|week))\b|\bfixed (?:a|the) gas leak\b|\bleak[^.?!]{0,30}\b(?:was|got|has been) fixed\b`, String.raw`\b(?:car|van|petrol|mower|fill (?:it|her|him) up|filling up)\b`,
    ),
  },
  {
    danger: "fire",
    is: any(
      String.raw`\bon fire\b`, String.raw`\bthere(?:'s| is| are|'re) (?:a |an )?(?:\w+ )?(?:fire|flames|smoke)\b`, String.raw`\b(?:caught|catching|has caught) fire\b`, String.raw`\bflames (?:coming|shooting|everywhere)\b`,
      String.raw`\bsmoke (?:is |was )?(?:coming|pouring|filling|everywhere|billowing)\b`, String.raw`\bsee(?:ing)? smoke\b`,
      String.raw`\b(?:plug|outlet|socket|panel|dryer|microwave|oven|toaster|boiler|furnace|heater|wire|wiring|battery|charger|fuse ?box|breaker)(?: is|'s| was| keeps| started) smoking\b`,
    ),
    not: /\b(?:prices?|playlist|music|sales?|outfit|team|hot sauce|fire (?:extinguisher|door|damage|alarm|pit|escape|exit|safety|class|station)|smoker|grill|bbq|barbecue|exhaust|tail ?pipe|chimney|vape|machine)\b/i,
  },
  {
    danger: "electric",
    is: any(
      String.raw`\bsparking\b`, String.raw`\b(?:see|seeing|saw|throwing|shooting|getting) (?:\w+ )?sparks\b`, String.raw`\bsparks (?:are |were |keep )?(?:coming|flying|shooting)\b`, String.raw`\b(?:live|bare|downed) (?:wire|cable|power ?line)s?\b`,
      String.raw`\b(?:got|getting|get|gave me|gives me) (?:a|an) (?:\w+ )?(?:shock|electric shock)s?\b(?: (?:from|off|when i touch|every time))?`, String.raw`\b(?:electrical|burning) smell\b|\bsmells? (?:of |like )?(?:electrical )?burning\b`,
      String.raw`\bwater\b[^.?!]{0,30}\b(?:fuse ?box|breaker|electrics?|electrical panel|outlet|socket)\b`,
    ),
    not: /\bspark(?:ing)? plugs?\b|\b(?:shock|shocked)\b[^.?!]{0,30}\b(?:bill|price|cost|quote|invoice|news|saw|heard)\b|\b(?:bill|price|quote)\b[^.?!]{0,30}\bshock\b|\bshock absorbers?\b/i,
  },
  {
    danger: "medical",
    is: any(
      String.raw`\bchest (?:pains?|hurts?|is hurting|(?:feels |is )(?:really |very )?tight|pressure)\b`, String.raw`\bhaving (?:an? )?(?:\w+ )?(?:seizure|fit|stroke|heart attack)\b(?! of)`, String.raw`\b${WHO}(?:'s| has| just)*\s+had (?:an? )?seizure\b`,
      String.raw`\b(?:can't|cannot|can not|cant|hard|harder|struggling|trouble|difficulty)(?: to| in)? breath(?:e|ing)?\b`, String.raw`\b(?:not|stopped|isn't) breathing\b`,
      String.raw`\b(?:face|tongue|throat|lips?|airway)\b[^.?!]{0,15}\b(?:clos(?:ing|ed)|swell\w*|swollen|drooping)\b`, String.raw`\b${WHO}(?:'s| has| have| just)*\s+(?:collapsed|passed out|fainted)\b`,
      String.raw`\bunresponsive\b|\b(?:won't|not|isn't) respond(?:ing)?\b(?! to (?:my|our|emails?|texts?|calls?|messages?))`, String.raw`\bunconscious\b`, String.raw`\bwon't wake up\b(?!\s+(?:for|early|until|till|before|in time|on time))`,
      String.raw`\b${WHO}(?:'s|'m| is| am| are|'re) choking\b`, String.raw`\bbleeding (?:\w+ )?(?:heavily|badly|to death|everywhere)\b`, String.raw`\bbleeding (?:won't|hasn't|has not|will not|doesn't) stop`, String.raw`\b(?:won't|can't|cannot|hasn't|will not) stop(?:ped)? (?:the )?bleeding\b`,
      String.raw`\belectrocuted\b`, String.raw`\b(?:drank|drunk|swallowed|ate|eaten) (?:some |a |the |my |his |her )?(?:\w+ )?(?:bleach|batter(?:y|ies)|poison|magnets?|antifreeze|detergent|drain cleaner|weed ?killer|chemicals?)\b`,
      String.raw`\bwaters? (?:have |has |just )*(?:broken|broke)\b`, String.raw`\bbaby is coming\b`, String.raw`\bcan't (?:move|feel) (?:my|his|her) (?:legs?|arms?|face|hands?)\b`, String.raw`\bcut (?:my|his|her) (?:\w+ )?(?:finger|thumb|hand|toe)s? off\b`,
    ),
    not: /\b(?:bias|sedation|sink|engine|drain|pipe|boiler|heavily any ?more|heart attack when|nearly had|almost had|stroke of)\b/i,
  },
  {
    danger: "animal",
    is: any(
      String.raw`\b(?:hit|run over|knocked down) by a (?:car|van|truck|bus|bike)\b`, String.raw`\bate (?:some |a |the |my )?(?:\w+ )?(?:chocolate|grapes|raisins|xylitol|onions?|slug pellets)\b`, String.raw`\b(?:stomach|belly)(?: is|'s)? (?:really )?(?:swollen|bloated|hard)\b`, String.raw`\bcan't (?:pee|wee|urinate)\b`,
    ),
  },
  {
    danger: "threat",
    is: any(
      String.raw`\b(?:partner|husband|wife|boyfriend|girlfriend|ex|dad|father|mum|mom|mother|step ?(?:dad|mum|mom)|he|she) (?:\w+ )?(?:hits|beats|chokes|strangles|hit|punched|attacked|hitting|beating|attacking) me\b`, String.raw`\b(?:going to|gonna|wants to|threatening to|trying to|says (?:he|she)'ll|threatened to) (?:kill|hurt|attack|stab|shoot) (?:me|us)\b`,
      String.raw`\b(?:scared|afraid|not safe) to go home\b`, String.raw`\b(?:someone|somebody|a man|a stranger|there(?:'s| is) (?:someone|somebody|a man))(?:'s| is| has| just)*\s*(?:breaking in|broken in|(?:in|inside|outside|breaking into|trying to (?:break|get) in(?:to)?)(?: (?:my|the|our))? ?(?:house|home|flat|apartment|garden)?)\b`,
      String.raw`\b(?:he|she|they|a man|someone|somebody|the man)(?:'s| has|'ve| have)?(?: got| with| has)? a (?:gun|knife)\b`, String.raw`\b(?:being|getting) followed\b`, String.raw`\bex\b[^.?!]{0,20}\bwon't leave\b`,
    ),
    not: /\b(?:from behind|cars? park|lights|motorway|highway|freeway|road|bumper|insurance|dented?|driving|tax|with a bill|up for|haircut|clean(?:ing|er)?|plumber|letting|already|helping|working|staying|viewing|last (?:week|month|year)|years? ago|jokes?|knife (?:sharpen|block|set))\b/i,
  },
];

/** What danger someone describes, or null. Judged sentence by sentence, so an ordinary one can't excuse the next. */
export function dangerIn(text: string): { danger: Danger; trigger: string } | null {
  for (const s of text.split(/(?<=[.!?;])\s+|\s+(?:but|and also)\s+/)) {
    for (const { danger, is, not } of RULES) {
      const m = s.match(is);
      if (!m || not?.test(s)) continue;
      if (danger === "medical" && AS_A_SUBJECT.test(s)) continue;
      if (danger === "animal" && !PET.test(text)) continue;
      // "I can't breathe, and the dog is barking" is about the caller.
      const before = s.slice(0, m.index), own = !PET.test(before + m[0]) && /\b(?:i|my)\b/.test(before);
      const pets = danger === "medical" && !own && PET.test(s);
      return { danger: pets ? "animal" : danger, trigger: m[0] };
    }
  }
  return null;
}
