import { readWays, staysPut } from "@/server/core/ways";

/**
 * "Where are you based?", "what's your address?", "do you cover Quincy?",
 * answered from the business's stored location and service area.
 *
 * Asked which state it was in, the model said "I'm in Massachusetts", as if it
 * were a person there. So the business answers, and a place is only called
 * covered when the stored area lists it. The whole message has to be the
 * question: "can you come to Quincy tomorrow" is a booking, for the model.
 */

export type Place = { addressLine1: string | null; city: string | null; region: string | null; serviceArea: string[] };

/** "MA" is read aloud as letters. */
const REGIONS: Record<string, string> = Object.fromEntries((
  "AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC D.C.,FL Florida,GA Georgia,HI Hawaii," +
  "ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota," +
  "MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina," +
  "ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas," +
  "UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming,AB Alberta,BC British Columbia,MB Manitoba," +
  "NB New Brunswick,NL Newfoundland and Labrador,NS Nova Scotia,NT Northwest Territories,NU Nunavut,ON Ontario,PE Prince Edward Island," +
  "QC Quebec,SK Saskatchewan,YT Yukon"
).split(",").map((x) => [x.slice(0, 2), x.slice(3)]));
const STREETS: Record<string, string> = { St: "Street", Ave: "Avenue", Rd: "Road", Blvd: "Boulevard", Dr: "Drive", Ln: "Lane", Hwy: "Highway", Pkwy: "Parkway" };

const YOU = String.raw`(?:are (?:you|y'?all)|you are|you're)(?: (?:guys|all|folks|people))?(?: (?:actually|currently))?`;
const DO_YOU = String.raw`(?:do|will|would) (?:you|y'?all)(?: (?:guys|all|folks|people))?(?: (?:also|still|actually))?`;
const PREMISES = "office|offices|shop|store|business|company|showroom|headquarters";
const whole = (...parts: string[]) => new RegExp(`^(?:${parts.join("|")})$`, "i");

/** Said before or after the question without changing it. */
const LEAD_IN = /^(?:(?:(?:hi|hello|hey)(?: there)?|okay|ok|so|and|but|um|uh|well|right|great|thanks|thank you|sorry|yes|yeah|no|quick question|just wondering|(?:can|could) you (?:please )?tell me|(?:may|can) i (?:ask|know)|i(?: was|'m| am)? (?:just )?wondering|i(?:'d like| would like| want| wanted) to know)\b[\s,.!]*)+/i;
const TAIL = /(?:[\s,]+(?:please|exactly|again|by the way|then|though|anyway|thanks|thank you))*[\s.?!]*$/i;

const WHERE = whole(
  `where ${YOU} (?:based|located|situated|from)(?: (?:at|out of|in))?`,
  `(?:in |from )?(?:what|which) (?:state|city|town|country|county|province|area|region|part of (?:the )?(?:town|city|state|country)) ${YOU}(?: (?:based|located|from))?(?: (?:in|out of))?`,
  `where(?:'s| is| are) (?:your (?:${PREMISES}|locations?)|the (?:business|company))(?: (?:based|located|at))?`,
  `(?:what|where)(?:'s| is) your location`,
  `${YOU} (?:a )?local(?: (?:company|business|firm|guys))?(?: to (?:me|the area))?`,
  `${YOU} near me`,
  `(?:what|which) (?:areas?|towns?|cities|places|neighbou?rhoods|zip ?codes) ${DO_YOU} (?:cover|serve|service|go to|come to|travel to)`,
  `what(?:'s| is) your (?:service|coverage) area`,
  `how far (?:out |away )?${DO_YOU} (?:travel|go|come|drive)(?: out)?`,
  `${DO_YOU} (?:cover|serve|service|come (?:out )?to) (?:my|our) (?:area|town|city|neighbou?rhood|zip ?code)`,
);
const ADDRESS = whole(
  `(?:what(?:'s| is)|(?:can|could|may) i (?:get|have)|do you have) (?:your(?: (?:business|office|shop|store|company|street|physical))?|the (?:business|office|shop|store|company)(?:'s)?) address`,
  `what(?:'s| is) the address (?:of|for) (?:your|the) (?:${PREMISES})`,
);
/** "the same building as the dentist" is not a place name, so what follows starts with a capital. */
const BASED_IN = new RegExp(`^${YOU} (?:based|located) (?:in|near|around|out of) ((?:the )?\\S+(?: \\S+){0,3})$`, "i");
const IN = new RegExp(`^${YOU} in ([^?.!]{2,40})$`, "i");
const COVER = [
  new RegExp(`^${DO_YOU} (?:cover|serve|service|come (?:out )?to|go (?:out )?to|travel (?:out )?to|work in|operate in) ([^?!]{2,60})$`, "i"),
  /^(?:can|could) you(?: guys)? (?:cover|service|serve|come (?:out )?to|get (?:out )?to) ([^?!]{2,60})$/i,
  /^(?:i'm|i am|i live|we're|we are|we live) in ([^?!]{2,60}?),? (?:and |so )?do you (?:guys )?(?:cover|serve|service|come|go)(?: out)?(?: to)?(?: (?:that|there|that area|here|us))?$/i,
];

const plain = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0]);
/** "Salem", "New Bedford", "Salem, New Hampshire", "02301". Not "AC" or "my house". */
const isName = (x: string) => /^\d{5}$/.test(x) || (x.split(/,? /).length <= 4 && x.split(/,? /).every((w) => /^[A-Z][a-z][a-z'-]*$|^St\.?$/.test(w)));
const NOT_A_PLACE = /\b(?:medicare|medicaid|aetna|cigna|bupa|insurance|botox|invisalign|accidents?|weddings?|parties|funerals?|breakfast|brunch|lunch|dinner|coffee|guinness|beer|wine|hondas?|toyotas?|fords?|mercedes|bmws?|audis?|teslas?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|today|tomorrow|tonight|weekends?|christmas|easter|thanksgiving|holidays?|english|spanish|french|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;

/** The answer, or null when the message is anything else. `facts`: the rest of what the business has written down. */
export function whereAnswer(text: string, places: Place[], facts: { category: string; key: string; value: string }[] = []): string | null {
  const q = text.trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ").replace(LEAD_IN, "").replace(TAIL, "");

  const areaFact = facts.find((f) => f.category === "area" && f.key === "Service area")?.value;
  const ways = readWays(facts), stays = staysPut(ways);
  const stored = stays ? [] : places.flatMap((p) => p.serviceArea);
  // "Austin, TX" typed into a comma-separated list is stored as two entries.
  const areas = [...new Set(stored.length || stays ? stored : areaFact?.split(",") ?? [])].map((a) => a.trim()).filter((a) => a && !REGIONS[a]);
  const regionOf = (p: Place) => REGIONS[p.region ?? ""] ?? p.region;
  const towns = [...new Set(places.map((p) => [p.city, regionOf(p)].filter(Boolean).join(", ")).filter(Boolean))];

  const covers = areas.length ? `cover ${list(areas.length > 7 ? [...areas.slice(0, 6), `${areas.length - 6} other places`] : areas)}` : "";
  const streets = places.filter((p) => p.addressLine1).map((p) =>
    [p.addressLine1!.replace(/\b(St|Ave|Rd|Blvd|Dr|Ln|Hwy|Pkwy)\b\.?(?=,|$)/g, (_, s) => STREETS[s]), p.city, regionOf(p)].filter(Boolean).join(", "));
  const how = !ways.includes("visit") ? "we work online or by phone, so nobody needs to travel"
    : ways.includes("online") ? "you can come to us, or we can do it online or by phone" : "customers come to us";
  const where = stays ? (ways.includes("visit") && streets.length ? `We're at ${streets.join(", and at ")}, and ${how}.`
      : towns.length ? `We're based in ${list(towns)}, and ${how}.`
      : `${how[0].toUpperCase()}${how.slice(1)}.${ways.includes("visit") ? " I don't have our address here, so the team will confirm it with you." : ""}`)
    : towns.length && covers ? `We're based in ${list(towns)}, and we ${covers}.`
    : towns.length ? `We're based in ${list(towns)}. I don't have a list of the areas we cover, so the team will confirm that with you.`
    : covers ? `We ${covers}. I don't have an office address here, but the team will confirm it if you need it.`
    : "I don't have our location here, so the team will confirm that with you.";

  if (WHERE.test(q)) return where;
  if (ADDRESS.test(q)) {
    if (streets.length) return `We're at ${streets.join(", and at ")}.`;
    return towns.length ? `We're based in ${list(towns)}. I don't have a street address here, so the team will confirm it with you.` : where;
  }

  const home = (x: string) => places.some((p) => [p.city, p.region, regionOf(p), `${p.city} ${p.region}`, `${p.city} ${regionOf(p)}`].some((h) => h && plain(h) === plain(x)));
  const named = (x: string) => plain(x).replace(/^the | area$/g, "");
  /** The stored entry for a place, with or without the business's own state after it. */
  const listed = (x: string) => areas.find((a) => plain(a) === named(x) ||
    places.some((p) => [p.region, regionOf(p)].some((r) => r && `${plain(a)} ${plain(r)}` === named(x))));

  const based = q.match(BASED_IN)?.[1];
  if (based) return /^(?:the )?[A-Z]/.test(based) ? where : null;
  const inside = q.match(IN)?.[1];
  // "Are you in today?" is not about a place, so it has to be one we know.
  if (inside) return listed(inside) || home(inside) || Object.entries(REGIONS).some((r) => r.some((n) => n === inside)) ? where : null;

  const asked = COVER.map((re) => q.match(re)?.[1]).find(Boolean);
  if (!asked) return null;
  const hit = listed(asked);
  if (hit) return `Yes, we cover ${hit}.`;
  if (home(asked)) return where;
  if (stays) {
    // "Do you cover Fords?" may not be about a place, so only asking us to travel is answered here.
    const there = /\b(?:come|go|travel|get) (?:out )?to\b/i.test(q) && (isName(asked) && !NOT_A_PLACE.test(asked) || /^(?:my|our) (?:house|home|place|flat|apartment)$/i.test(asked));
    return there ? `We don't travel to customers. ${where}` : null;
  }
  const name = asked.replace(/^the /i, "").replace(/ area$/i, "");
  if (!isName(name) || NOT_A_PLACE.test(name)) return null;
  // "Do you service Trane?" is in the facts, and "within 20 miles of Salem" needs reading: both are for the model.
  const known = ` ${plain([...areas, ...facts.map((f) => `${f.key} ${f.value}`)].join(" . "))} `;
  if (known.includes(` ${plain(name)} `)) return null;
  return `I can't say for certain about ${name}, so the team will confirm that with you.`;
}
