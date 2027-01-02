import {
  CHANNELS, CUES, EXCLUDE_LOCAL, isRepair, KINDS, LISTENING, PLACES, PLANNED, PLAYBOOK_VERSION, segmentsFor, tradeOf, URGENT, WORN, WORN_EXTRA,
  type Angle, type Channel, type ChannelId, type Kind, type SegmentRule, type Trade,
} from "./playbook";

/**
 * From a short brief to a testable plan, by rule and with no model. Pure: no
 * database, so the page, the test and the learner all see the same plan.
 */

export type Brief = {
  kind: Kind;
  sells: string;
  /** What a typical sale comes to. */
  price: number;
  /** Share of the price left before advertising, 1-100. */
  marginPct: number;
  /** How many times a new customer buys, on average. */
  orders: number;
  monthlyBudget: number;
  whoBuys: string;
  area: string;
  site: string;
  socials: string;
  videos: boolean;
  customerList: boolean;
};

/* ── What we refuse to target ───────────────────────────────────────────── */

const PEOPLE = "(?:people|persons?|men|women|guys|girls|boys|customers?|buyers?|clients?|families|folks|communit(?:y|ies)|couples)";
const SENSITIVE: [string, RegExp][] = [
  ["health", /\b(?:diabet\w*|cancer|depress(?:ed|ion)|anxiety|adhd|autis\w*|arthrit\w*|obes\w*|overweight|pregnan\w*|infertil\w*|disab(?:led|ilit\w*)|hiv|addict\w*|alcoholics?|chronic pain|back pain|mental health|illness(?:es)?|patients? with|eating disorders?)\b/i],
  ["religion", /\b(?:christians?|catholics?|muslims?|islamic|jew(?:s|ish)|hindus?|sikhs?|buddhists?|atheists?|mormons?|religious|church ?goers?)\b/i],
  ["ethnicity", new RegExp(`\\b(?:(?:black|white|brown|asian|african|arab|indian|chinese|mexican) ${PEOPLE}|african[- ]americans?|hispanics?|latin[oax]s?|asians|arabs|immigrants?|ethnic\\w*|racial\\w*)\\b`, "i")],
  ["sexuality", /\b(?:gay|lesbians?|bisexuals?|lgbt\w*|queer|transgender|trans (?:men|women|people)|homosexuals?|heterosexuals?|sexual orientation)\b/i],
  ["finances", new RegExp(`\\b(?:low[- ]income|high[- ]income|in debt|bad credit|poor credit|credit scores?|bankrupt\\w*|on benefits|broke ${PEOPLE}|poor ${PEOPLE}|(?:rich|wealthy) ${PEOPLE}|payday)\\b`, "i")],
];
const CHILDREN = /\b(?:kids?|child(?:ren)?|toddlers?|teen(?:s|agers?|aged?)?|minors?|under[- ]?(?:18|16|13)s?|school ?(?:kids|children|girls|boys)|high school(?:ers| students)?|pupils)\b/i;
/** An adult buying for a child is an adult buyer. */
const ADULT_FOR_CHILD = /\b(?:parents?|m[uo]ms?|mothers?|dads?|fathers?|grandparents?|famil(?:y|ies)|guardians?|teachers?|adults?)\b[^,.;]*?\b(?:of|for|with|whose)\b[^,.;]*/gi;

function namesMinorAge(text: string): boolean {
  const ages = [
    ...text.matchAll(/\b(?:aged?|ages|women|men|people|girls|boys|customers?|buyers?)\s+(?:from\s+)?(\d{1,2})\b(?!\s*%)/gi),
    ...text.matchAll(/\b(\d{1,2})\s*(?:(?:-|–|to)\s*\d{1,2})?[\s-]*(?:years?[- ]olds?|year[- ]olds?|yo\b|y\/o)/gi),
  ];
  return ages.some((m) => Number(m[1]) < 18);
}

/** "A furnace that is 15 years old" gives the age of a furnace, not of a buyer. */
const THING = "(?:furnaces?|boilers?|heaters?|heat pumps?|systems?|units?|air con\\w*|acs?|roofs?|homes?|houses?|buildings?|propert(?:y|ies)|pipes?|plumbing|wiring|panels?|windows?|doors?|cars?|vans?|kitchens?|bathrooms?|appliances?|equipment|mattress(?:es)?|sofas?)";
const THING_AGE = new RegExp(
  `\\b${THING}\\b(?:\\s+(?:that|which|is|are|was|were|now|already|over|about|around|nearly|at least|more than))*\\s+\\d{1,2}\\+?[\\s-]*years?[- ]old\\b` +
  `|\\b\\d{1,2}\\+?[\\s-]*years?[- ]old\\s+(?:\\w+\\s+)?${THING}\\b`, "gi");

/** The sensitive trait a description of people names, or null. */
export function sensitiveTrait(text: string): string | null {
  for (const [name, re] of SENSITIVE) if (re.test(text)) return name;
  const adults = text.replace(THING_AGE, " ").replace(ADULT_FOR_CHILD, " ");
  return CHILDREN.test(adults) || namesMinorAge(adults) ? "under-18s" : null;
}

/* ── Products with their own advertising rules ──────────────────────────── */

export type Caution = { category: string; rule: string; /** Customer lists of this business reveal something sensitive. */ noLists?: boolean };
const CAUTIONS: (Caution & { re: RegExp })[] = [
  { category: "housing", re: /\b(?:real estate|estate agen\w+|letting agen\w+|apartments?|(?:homes?|houses?|flats?|rooms?|property|properties) (?:for (?:sale|rent)|rentals?|to let)|property management|realtors?)\b/i,
    rule: "Declare the housing category in Meta. No choosing gender, age, ZIP code or lookalikes." },
  { category: "jobs", re: /\b(?:recruit\w*|staffing|job (?:board|ads?|listings?)|hiring|employment agency)\b/i,
    rule: "Declare the employment category in Meta. No choosing gender, age, ZIP code or lookalikes." },
  { category: "credit and finance", re: /\b(?:loans?|mortgages?|credit (?:cards?|repair)|insurance|lending|debt|investment\w*|financial (?:advice|products?|services?))\b/i,
    rule: "Declare the financial products category in Meta. No choosing gender, age, ZIP code or lookalikes." },
  { category: "health", re: /\b(?:clinics?|medical|dent(?:al|ists?)|physio\w*|therap(?:y|ies|ists?)|pharmac\w*|weight[- ]loss|supplements?|med ?spas?|botox|doctors?|surger(?:y|ies)|counsell?ing|fertility)\b/i, noLists: true,
    rule: "Never suggest in an advert that the reader has a condition. Customer lists show who was treated, so Leadgen won't export them." },
  { category: "politics", re: /\b(?:political|election|campaign donations?|lobby\w*)\b/i, noLists: true,
    rule: "Political adverts need platform authorisation, and Meta no longer runs them in the EU." },
  { category: "age-restricted goods", re: /\b(?:alcohol|wines?|beers?|spirits|whisk(?:e)?y|vapes?|tobacco|cigar\w*|cannabis|cbd|gambling|betting|casino|firearms?|knives)\b/i,
    rule: "Check each platform's rules for your country before paying for anything: some ban these adverts or limit them to adults." },
];

export function cautionsFor(sells: string): Caution[] {
  const found = CAUTIONS.filter((c) => c.re.test(sells)).map(({ re: _re, ...c }) => c);
  // Selling to children is ordinary for a parent's shop; selling something that reveals a trait is not.
  const trait = sensitiveTrait(sells);
  return !trait || trait === "under-18s" || found.some((c) => c.noLists) ? found : [...found, {
    category: `products that suggest someone's ${trait}`, noLists: true,
    rule: "Never suggest in an advert that you know this about the reader. A customer list would reveal it, so Leadgen won't export one.",
  }];
}

/* ── The brief ──────────────────────────────────────────────────────────── */

export type BriefErrors = Partial<Record<keyof Brief, string>>;

const amount = (v: unknown) => {
  const s = String(v ?? "").trim().replace(/[$£,\s]/g, "");
  return s === "" ? NaN : Number(s);
};

export function readBrief(raw: Record<string, unknown>): { ok: true; brief: Brief } | { ok: false; errors: BriefErrors } {
  const text = (k: string) => String(raw[k] ?? "").replace(/\s+/g, " ").trim();
  const errors: BriefErrors = {};
  const brief: Brief = {
    kind: text("kind") as Kind, sells: text("sells"), price: amount(raw.price), marginPct: amount(text("marginPct").replace("%", "")),
    orders: text("orders") ? amount(raw.orders) : 1, monthlyBudget: text("monthlyBudget") ? amount(raw.monthlyBudget) : 0,
    whoBuys: text("whoBuys"), area: text("area"), site: text("site"), socials: text("socials"),
    videos: raw.videos === true || raw.videos === "on", customerList: raw.customerList === true || raw.customerList === "on",
  };
  if (!Object.hasOwn(KINDS, brief.kind)) errors.kind = "Choose the kind of business.";
  if (brief.sells.length < 3 || brief.sells.length > 120) errors.sells = "Say what you sell in 3 to 120 characters.";
  if (!(brief.price > 0 && brief.price <= 1_000_000)) errors.price = "Enter what a typical sale comes to.";
  if (!(brief.marginPct >= 1 && brief.marginPct <= 100)) errors.marginPct = "Enter a percentage from 1 to 100.";
  if (!(brief.orders >= 1 && brief.orders <= 100)) errors.orders = "Enter 1 or more.";
  if (!(brief.monthlyBudget >= 0 && brief.monthlyBudget <= 10_000_000)) errors.monthlyBudget = "Enter a monthly amount, or 0.";
  if (!brief.area || brief.area.length > 200) errors.area = "Say where you sell or ship, in under 200 characters.";
  for (const k of ["whoBuys", "site", "socials"] as const) if (brief[k].length > 400) errors[k] = "Keep this under 400 characters.";
  const trait = sensitiveTrait(brief.whoBuys);
  if (trait) {
    errors.whoBuys = `This describes people by ${trait === "under-18s" ? "being under 18" : trait}. Leadgen won't target that. ` +
      "Describe the situation they buy in instead, such as “needs it before a trip”.";
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, brief };
}

/* ── The plan ───────────────────────────────────────────────────────────── */

/** Spend this many times a sale's worth with no sale, then stop: at break-even that is about a 1 in 20 chance (e^-3). */
export const STOP_MULTIPLE = 3;
const MAX_TESTS = 6;

export type Test = { id: string; segment: SegmentRule; channelId: ChannelId; channel: Channel; angle: Angle };
/** What the business's own jobs say about where to start. Worked out in own.ts from groups, never from one person. */
export type Evidence = {
  /** Buyer groups with enough completed jobs, most valuable first. */
  segments: string[];
  /** Paid channels that already bring completed jobs for less than a customer is worth, and ones that cost more. */
  works: ChannelId[];
  costly: ChannelId[];
  /** Share of enquiries that became completed jobs, when there are enough to say. */
  closeRate: number | null;
};

export type Plan = {
  version: string;
  /** The trade the wording was chosen for, if it is one we know. */
  trade: Trade | null;
  segments: (SegmentRule & { plays: { id: ChannelId; channel: Channel }[] })[];
  /** Every paid combination, in the order to try them. */
  queue: Test[];
  /** What one new customer is worth before advertising. */
  worth: number;
  /** Spend at which a test with no sale stops. */
  perTest: number;
  /** The tests to run first; `months` is how long the budget takes to fund them. */
  first: { tests: Test[]; total: number; months: number };
  cautions: Caution[];
  notes: string[];
  listening: typeof LISTENING;
  /** Free places and people to meet customers through. */
  places: string[];
};

/** The one kind of job a description is about, or null when it names both or neither. */
export function workKind(text: string): "urgent" | "planned" | null {
  const planned = PLANNED.test(text);
  return planned === URGENT.test(text) ? null : planned ? "planned" : "urgent";
}

/** Does this business mend or improve homes, so that breakdowns and bigger jobs are its buying moments? */
export function mendsThings(b: Pick<Brief, "kind" | "sells" | "whoBuys">): boolean {
  const trade = tradeOf(b.kind, b.sells);
  return b.kind === "local_service" && !trade?.segments && (Boolean(trade) || isRepair(b.sells, b.whoBuys));
}

/** Moves the listed items to the front, in the order given; the rest keep their places. */
function frontload<T>(items: T[], first: string[], id: (t: T) => string): T[] {
  const rank = (t: T) => { const i = first.indexOf(id(t)); return i < 0 ? first.length : i; };
  return [...items].sort((a, b) => rank(a) - rank(b));
}

export function buildPlan(b: Brief, own?: Evidence | null): Plan {
  const worn = WORN.test(b.sells);
  const local = b.kind === "local_service";
  const trade = tradeOf(b.kind, b.sells), repair = mendsThings(b), rules = segmentsFor(b.kind, trade, repair);
  // What they say they sell decides: last year's repairs shouldn't steer a plan for replacements.
  // If that could be either, their completed jobs do, and then how they describe the buyer.
  const cued = repair ? [] : rules.map((s) => s.id).filter((id) => CUES[id]?.test(b.whoBuys));
  const stated = repair ? workKind(b.sells) : null, described = repair ? workKind(b.whoBuys) : null;
  const lead = stated ? [stated] : repair && own?.segments.length ? own.segments : described ? [described] : cued;
  const segments = frontload(rules, lead, (s) => s.id).map((s) => {
    const words = trade?.words[s.id] ?? s.words;
    const channels = frontload(s.channels, own?.works ?? [], (c) => c)
      .sort((x, y) => Number(own?.costly.includes(x) ?? false) - Number(own?.costly.includes(y) ?? false));
    return {
      ...s, words,
      ...(worn && s.channels.some((c) => CHANNELS[c].paid) ? {
        objections: [...WORN_EXTRA.objections, ...s.objections],
        words: [...WORN_EXTRA.words, ...words],
      } : {}),
      plays: channels.map((id) => ({ id, channel: CHANNELS[id] as Channel })),
    };
  });

  // First idea and first channel for every segment, before second choices.
  const queue: Test[] = [];
  const add = (s: (typeof segments)[number], a: number, c: number) => {
    const play = s.plays.filter((p) => p.channel.paid)[c];
    if (!play) return;
    // A film idea can't be a text advert, unless the group has nothing else to say.
    const text = s.angles.filter((x) => !x.film);
    const angle = (play.channel.visual || !text.length ? s.angles : text)[a];
    const id = angle && `${s.id}.${play.id}.${angle.id}`;
    if (!angle || queue.some((t) => t.id === id || (play.channel.noCopy && t.channelId === play.id))) return;
    queue.push({ id, segment: s, channelId: play.id, channel: play.channel, angle: worn && play.channel.visual ? { ...angle, show: `${angle.show} ${WORN_EXTRA.show}` } : angle });
  };
  // When one kind of job clearly leads, try it in two places before moving on.
  for (const s of segments.filter((x) => local && x.id === lead[0])) { add(s, 0, 0); add(s, 0, 1); }
  for (let a = 0; a < 2; a++) for (let c = 0; c < 3; c++) for (const s of segments) add(s, a, c);

  const worth = (b.price * b.marginPct * b.orders) / 100;
  const perTest = Math.ceil(worth * STOP_MULTIPLE);
  const affordable = Math.min(MAX_TESTS, queue.length, Math.floor(b.monthlyBudget / perTest));
  const count = b.monthlyBudget > 0 ? Math.max(1, affordable) : 0;
  const total = count * perTest;

  const notes: string[] = [];
  if (!b.monthlyBudget) notes.push("With no ad budget, start with the free channels below.");
  else if (!affordable) notes.push("Your monthly budget can't finish one test in a month. Run one test for longer, and do the free channels first.");
  else if (count === 1) notes.push("The budget covers one test at a time, so you will learn whether it works, not which idea is best.");
  const first = queue.slice(0, count);
  if (count && perTest > b.monthlyBudget) {
    notes.push(own?.closeRate
      ? `At this budget sales come slowly. About ${Math.round(own.closeRate * 100)}% of your enquiries become completed bookings, so until sales arrive, compare what an enquiry costs with what it is worth to you (see Your own bookings).`
      : "At this budget sales come slowly. Until they arrive, compare the cost of each booked visit with the share of your visits that turn into sales.");
  }
  if (!b.site && b.kind === "online_store") notes.push("You have no website listed. Adverts need a page where people can buy, so set that up first.");
  else if (!b.site && first.some((t) => t.channelId === "google_search")) notes.push("You have no website listed. A search advert has to open a page, even a simple one with your phone number, area and prices.");
  if (!b.videos && first.some((t) => t.channel.visual)) notes.push("You have no videos yet. A phone clip of the product or your work is enough for a first test.");
  if (b.customerList) notes.push("Your customer list helps only where people agreed to be matched for advertising. See Customer lists below.");

  return {
    version: PLAYBOOK_VERSION, trade, segments, queue, worth, perTest,
    first: { tests: first, total, months: count ? Math.max(1, Math.ceil(total / b.monthlyBudget)) : 0 },
    cautions: cautionsFor(b.sells), notes, listening: LISTENING, places: trade?.places ?? PLACES[b.kind],
  };
}

/** What to call a test on the page. Google writes its own local adverts, so there the channel is the test. */
export const testTitle = (t: Test) => (t.channel.noCopy ? t.channel.name : t.angle.hook);
export const testName = (t: Test) => (t.channel.noCopy ? t.channel.name : `${t.segment.name} · ${t.channel.name} · ${t.angle.hook}`);

/** Whole amounts, except small ones, where rounding would change the meaning. */
export function money(n: number, currency = "USD"): string {
  const digits = Math.abs(n) < 10 && !Number.isInteger(n) ? 2 : 0;
  return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

/** Plain text for one channel, to paste into the ad platform or hand to whoever runs the ads. */
export function campaignBrief(b: Brief, plan: Plan, tests: { test: Test; budget: number }[], currency = "USD"): string {
  const { channel, channelId } = tests[0].test;
  const search = channelId === "google_search", localWork = b.kind !== "online_store";
  // A driving school must not leave out "course".
  const sold = [b.sells, ...Object.values(plan.trade?.words ?? {}).flat()].join(" ").toLowerCase();
  const leaveOut = [...EXCLUDE_LOCAL.filter((w) => !new RegExp(`\\b${w}\\b`, "i").test(sold)), ...(plan.trade?.exclude ?? [])];
  return [
    `CAMPAIGN BRIEF: ${channel.name}`,
    `Product: ${b.sells}`,
    `Where: ${b.area}`,
    ...(b.site && !channel.noCopy ? [`Page to send people to: ${b.site}`] : []),
    `Set-up: ${channel.method}`,
    ...(channel.noCopy ? [] : [search
      ? "Audience: anyone searching these words in the area above, adults 18 and over. Don't add sensitive traits."
      : "Audience: keep it broad, adults 18 and over, in the area above. Don't add sensitive traits."]),
    `Aim for: sales, not clicks. ${channel.signal}`,
    ...(search && b.kind === "local_service" ? ["Calls: show your phone number, and run it only in the hours someone can answer."] : []),
    ...(search && localWork ? [`Leave out searches with: ${leaveOut.join(", ")}. Check the search terms report each week and add more.`] : []),
    ...(tests.length > 1 ? ["Budget: give each test its own budget, so the platform can't starve one."] : []),
    ...(channelId === "meta_broad" ? [`Meta may say "learning limited". That is expected at this size.`] : []),
    `Stop rule: stop a test after ${money(plan.perTest, currency)} with no sale. Allow for late sales first.`,
    ...plan.cautions.map((c) => `Special rules (${c.category}): ${c.rule}`),
    ...tests.flatMap(({ test: t, budget }, i) => [
      "",
      `TEST ${i + 1}: ${channel.noCopy ? channel.name : `${t.segment.name} (an idea to test, not a fact)`}`,
      `Name it in the platform: ${t.id}`,
      `Budget: ${money(budget, currency)}`,
      ...(channel.noCopy ? ["Google builds the advert from your Business Profile, so keep the photos, hours, services and reviews there up to date."] : [
        `Situation: ${t.segment.situation}`,
        `Opening line: ${t.angle.hook}${search ? " (Google headlines hold 30 characters, so split or shorten it)" : ""}`,
        `${channel.visual ? "Show" : "Say, here and on the page"}: ${t.angle.show}`,
        `Answer these doubts: ${t.segment.objections.join(" / ")}`,
        // Alone, "reviews" or "near me" would buy everyone's searches.
        search && !plan.trade?.words[t.segment.id] ? `Searches to try: “${b.sells.toLowerCase()}” together with each of: ${t.segment.words.join(", ")}`
          : `${search ? "Searches to try" : "Words to try"}: ${t.segment.words.join(", ")}`,
        ...(channel.visual ? [`Creator to look for: ${t.segment.creator}`] : []),
      ]),
    ]),
  ].join("\n");
}
