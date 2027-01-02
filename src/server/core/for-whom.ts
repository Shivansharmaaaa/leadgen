import { bareName, NOT_A_NAME } from "./extract";

/**
 * Who a booking is for, when it isn't the person talking: a child, a second
 * dog, a mother. Worked out by rule, because the 3B voice model leaves
 * arguments out: a parent who booked Leo and then Mia got one booking and was
 * told both were done.
 *
 * shortcut: names need a capital, which speech recognition gives them and some
 * typists don't; "two dogs" with no names isn't counted. Ask the model for a
 * name too, once it can be relied on to pass one.
 */
export type Person = { /** Empty for the customer, in a list with somebody else: "… and one for me". */ name: string; /** What they were called before the name came: "daughter". */ was?: string };

const CHILD_OR_PET = "son|daughter|boy|girl|kid|child|baby|toddler|stepson|stepdaughter|grandson|granddaughter|grandchild|niece|nephew|dog|puppy|pup|cat|kitten|pet|rabbit|horse|pony";
const ADULT = "wife|husband|partner|fiancée?|boyfriend|girlfriend|mum|mom|mother|dad|father|nan|gran|grandma|grandmother|grandad|grandpa|grandfather|sister|brother|aunt|uncle|cousin|friend|neighbou?r|flatmate|roommate";
const OTHER = "(?:(?:other|older|younger|eldest|oldest|youngest|little|second|first|new)\\s+)?";
/** "José", "DeShawn", "O'Brien". */
const WORD = "[A-ZÀ-Þ][a-zà-ÿ'-]+(?:[A-Z][a-z]+)?";
const NAME = `(${WORD}(?:\\s+${WORD})?)`;
/** What can follow a name that ends the thought. "For Express Entry", "my son Leo's room" don't pass. */
const END = "(?![a-z-])(?!\\s*[A-Z'])";
/** Someone mentioned for another reason: "my daughter Emma recommended you". */
const NOT_THE_ONE = "(?!\\s+(?:recommend|told|tells|said|says|suggest|found|used|uses|works|gave|goes|went|will|can|lives|sent|is (?:at|home|here|there)))";

const RELATION_NAMED = new RegExp(`\\b(?:[Mm]y|[Oo]ur)\\s+${OTHER}(?:${CHILD_OR_PET}),?\\s+${NAME}${END}${NOT_THE_ONE}`, "g");
const FOR_RELATION = new RegExp(`\\b(?:[Ff]or|[Bb]ook|[Gg]et|[Bb]ring|[Ff]it|[Ss]queeze|[Ss]ee)\\s+(?:[Mm]y|[Oo]ur)\\s+(${OTHER}(?:${CHILD_OR_PET}|${ADULT}))\\b(?:,?\\s+${NAME}${END})?(?!'s?\\s+(?!name))`, "g");
/** "Can my daughter have a trial lesson?", "my son needs a check-up". */
const RELATION_NEEDS = new RegExp(`\\b(?:[Mm]y|[Oo]ur)\\s+(${OTHER}(?:${CHILD_OR_PET}))\\s+(?:needs|could do with|have|come|be seen|wants|is due|has)\\s+(?:an?|in|to be seen|his|her|their)\\b`, "g");
const STATED = /\b(?:[Hh]is|[Hh]er|[Tt]heir|[Ii]ts|(?:[Mm]y|[Oo]ur|[Tt]he)\s+(?:[\w-]+\s+){0,2}?(?:SOMEONE)'?s)\s+(?:first\s+)?name(?:'s|\s+is)\s+([A-Z][a-z'-]+)/g;
const STATED_NAME = new RegExp(STATED.source.replace("SOMEONE", `${CHILD_OR_PET}|${ADULT}`), "g");
const WORK = "[Bb]ook(?:ed|ing)?(?: in)?|[Aa]ppointments?|[Ss]lots?|visits?|sessions?|lessons?|check-?ups?|trims?|cuts?|haircuts?|grooms?|one|another|times?|spaces?|same";
const AND = `${NAME}((?:(?:,\\s*(?:and\\s+)?|\\s+and\\s+)${WORD})*)${END}`;
const FOR_NAME = new RegExp(`\\b(?:${WORK})\\b[^.?!]{0,25}?\\bfor\\s+${AND}`, "g");
const BOOK_NAME = new RegExp(`\\b(?:[Bb]ook(?: in)?|[Gg]et|[Bb]ring|[Ff]it|[Ss]queeze)\\s+${AND}\\s+(?:in|on|for|at|booked|too|as well)\\b`, "g");
/** After somebody has been named: "and Mia too", "Mia as well, please", "now Mia". */
const AND_ALSO = new RegExp(`(?:^|[.!?,]\\s*)(?:[Oo]h,?\\s+|[Yy]es,?\\s+|[Oo]kay,?\\s+)*(?:(?:[Aa]nd|[Aa]lso|[Nn]ow|[Tt]hen|[Nn]ext)\\s+)+(?:for\\s+|book\\s+|it's\\s+)?${NAME}${END}(?=\\s*(?:$|[.,!?]|too|as well|also|please|next|at|on))`, "g");
const TOO = new RegExp(`${NAME}\\s+(?:too|as well)\\b`, "g");
const AND_ME = /\b(?:one|another|same|appointment|slot|booking|time) for (?:me|myself)\b|\bfor (?:me|myself),? (?:too|as well)\b|\bmyself (?:too|as well)\b|\band (?:one |also )?(?:for )?myself\b/i;

/** The agent asked what somebody else is called, so a bare name is theirs: "What's your dog's name?" */
const ASKS_THEIR_NAME = new RegExp(
  `\\b(?:his|her|their|its|(?:your|the)\\s+(?:[\\w-]+\\s+){0,2}?(?:${CHILD_OR_PET}|${ADULT})'?s)\\s+(?:first\\s+|full\\s+)?name\\b[^?]*\\?` +
  `|\\bname of (?:your|the) (?:[\\w-]+ )?(?:${CHILD_OR_PET}|${ADULT})\\b[^?]*\\?|\\bwho(?:'s| is| will)\\b[^?]{0,30}\\bfor\\?`, "i");
export const asksTheirName = (line: string): boolean => ASKS_THEIR_NAME.test(line.replace(/[’‘]/g, "'"));

const A_TIME_OR_PLACE = /\b(?:Christmas|Easter|Diwali|Eid|Hanukkah|Thanksgiving|Halloween|Valentine'?s?|New Year'?s?|Road|Street|Avenue|Lane|Drive|Close|Court|House)\b|^(?:Botox|Invisalign|Pilates|Yoga|Zumba|Ramadan|Lent|Table|Grade|Year|Level|Honda|Toyota|Ford|Nissan|Mazda|Hyundai|Kia|Volvo|Audi|Mercedes|Tesla|Vauxhall|Skoda|Renault|Peugeot|Jeep|Chevy|Chevrolet|Subaru|Lexus)\b|^(?:Dr|Mr|Mrs|Ms|Miss|Prof)\b/;
const isName = (w: string) => !A_TIME_OR_PLACE.test(w) && !w.split(/\s+/).some((x) => NOT_A_NAME.has(x.toLowerCase()) || x.toLowerCase() === "may");

/** Everyone one caller's turn says a booking is for, in the order said. `stated`: the name of somebody already spoken of. */
function inTurn(said: string, asked: string | undefined, somebody: boolean): { name: string; label?: string; stated?: boolean }[] {
  const t = said.replace(/[’‘]/g, "'"), hits: { at: number; name: string; label?: string; stated?: boolean }[] = [];
  const add = (at: number, name: string | undefined, more: { label?: string; stated?: boolean } = {}) => {
    if (name && (more.label === name || isName(name)) && !hits.some((h) => h.name === name)) hits.push({ at, name, ...more });
  };
  for (const m of t.matchAll(RELATION_NAMED)) add(m.index, m[1]);
  for (const m of t.matchAll(FOR_RELATION)) { const label = m[1].toLowerCase(); add(m.index, m[2] && isName(m[2]) ? m[2] : label, m[2] && isName(m[2]) ? {} : { label }); }
  for (const m of t.matchAll(RELATION_NEEDS)) add(m.index, m[1].toLowerCase(), { label: m[1].toLowerCase() });
  for (const m of t.matchAll(STATED_NAME)) add(m.index, m[1], { stated: true });
  for (const re of [FOR_NAME, BOOK_NAME]) for (const m of t.matchAll(re)) {
    for (const name of [m[1], ...(m[2].match(new RegExp(WORD, "g")) ?? [])]) add(m.index, name);
  }
  if (asked && asksTheirName(asked)) for (const part of t.split(/\s+and\s+|,\s*/).map((x) => x.replace(/^(?:(?:it|he|she|they)'?(?:s|re)?|(?:his|her) name'?s?)\s+(?:called\s+|named\s+|is\s+)?(?=[A-ZÀ-Þ])/, "")).filter((x) => !/^(?:it|he|she|they)'?(?:s|re)?\b/i.test(x))) add(0, bareName(part) ?? undefined, { stated: true });
  if (somebody || hits.length) {
    for (const re of [AND_ALSO, TOO]) for (const m of t.matchAll(re)) add(m.index, m[1]);
    const me = t.match(AND_ME);
    if (me) hits.push({ at: me.index!, name: "" });
  }
  return hits.sort((a, b) => a.at - b.at);
}

/**
 * Everyone the customer has asked to book, in the order they came up. Empty when it is only ever for the customer.
 * `work`: the business's own words for what it does, so "a slot for Balayage" books nobody called Balayage.
 */
export function peopleFor(ordered: { direction: string; body: string }[], work: string[] = []): Person[] {
  const terms = new Set(work.join(" ").toLowerCase().match(/[a-z'-]{3,}/g) ?? []);
  const people: Person[] = [];
  ordered.forEach((m, i) => {
    if (m.direction !== "inbound") return;
    const asked = ordered.slice(0, i).reverse().find((x) => x.direction === "outbound")?.body;
    for (const { name, label, stated } of inTurn(m.body, asked, people.length > 0)) {
      if (people.some((p) => p.name === name || p.was === name)) continue;
      if (!label && !stated && name && name.toLowerCase().split(/\s+/).some((w) => terms.has(w))) continue;
      // "For my daughter", then "her name's Emma": one person, not two.
      const unnamed = stated ? people.find((p) => p.name !== "" && p.name === p.was) : undefined;
      if (unnamed) unnamed.name = name;
      else people.push(label ? { name, was: label } : { name });
    }
  });
  return people;
}

/** How the agent is told of them: "Leo", "your daughter", "the customer". */
export const calledBy = (p: Person): string => (p.name === "" ? "the customer" : p.name === p.was ? `your ${p.name}` : p.name);
/** The first line of a booking's notes, where the calendar, the webhook and the team read it. */
export const forLine = (p: Person): string => `For ${p.name === p.was ? `their ${p.name}` : p.name}.`;
