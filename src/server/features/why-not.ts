import { and, asc, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { db, appointments, conversations, events, messages } from "@/server/db";

/**
 * Why customers didn't book, in their own words.
 *
 * Only what somebody said counts as a reason, and each comes with the line it
 * was read from. Most people just stop replying: they are counted as not having
 * said, never guessed at. Rules, not a model, so it is the same every time.
 *
 * shortcut: rules find a bit over half of the reasons in messages they have
 * never seen (why-not-blind-2.json). When a model can be relied on, have it
 * read what these leave as null.
 * It reads; it sends and changes nothing.
 */
export const REASONS = {
  price: "The price",
  times: "No time suited them",
  elsewhere: "Went to somebody else",
  sorted: "Already sorted",
  later: "Not yet",
  deciding: "Still deciding",
  not_offered: "You don't do it, or don't go there",
} as const;
export type WhyNot = keyof typeof REASONS;

const any = (...parts: string[]) => new RegExp(parts.join("|"), "i");

/** They are turning it down, whatever the reason. Lets a sum of money or a day count as one. */
const NO_THANKS = String.raw`(?:\b(?:no thanks?|no thx|never ?mind|forget (?:it|that)|i['’]?ll pass|(?:going|gonna) (?:to )?(?:pass|leave it)|leave it|(?:give|giving) (?:it|that) a miss|i['’]?m (?:good|out)|we['’]?re out|no point|won['’]?t (?:go|be going) ahead|not (?:going|gonna) (?:to )?(?:work|happen)|it['’]?s a no|wasting your time|don['’]?t worry|dont worry)\b|,? so no\b)`;
const near = (what: string) => [`${what}.*${NO_THANKS}`, `${NO_THANKS}.*${what}`];

const MONEY = String.raw`(?:[$£€] ?\d|\b(?:quid|pounds?|dollars?|bucks|grand|hundred|thousand|price|prices|cost|costs|fee|fees|quote|money)\b)`;
const WHEN = String.raw`\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|weekday|weekends?|mornings?|afternoons?|evenings?|weeks?|months?|dates?|times?|slots?|daytime|opening|january|february|march|april|june|july|august|september|october|november|december|\d{1,2}(?:st|nd|rd|th))\b`;
const PEOPLE = String.raw`(?:wife|husband|partner|mum|mom|dad|parents|boss|landlord|landlady|tenants?|boyfriend|girlfriend|flat ?mates?|room ?mates?|house ?mates?|other half|better half|missus|manager|co-?owner|son|daughter|sister|brother|family|team)`;
const A_TRADE = String.raw`(?:plumber|groomer|mechanic|garage|salon|dealer(?:ship)?|agent|agency|tutor|cleaner|electrician|stylist|barber|firm|company|guy|bloke|man|lady|woman|shop|place|crew|engineer|movers?|florist|one|person)`;

/** In order: a firmer reason wins over a softer one in the same message. */
const RULES: [WhyNot, RegExp, RegExp?][] = [
  ["elsewhere", any(
    String.raw`\b(?:went|gone|going|go|booked(?: in)?|signed(?: \w+)?(?: up)?|sticking|stick|sorted) (?:\w+ )?with (?:some(?:one|body) else|another|a (?:different|new|local|mobile|cheaper)|the other|her\b|him\b|them\b|(?:my|our) (?:usual|regular|old)|a ${A_TRADE})`,
    String.raw`\b(?:found|got|hired|booked|using|chose|chosen|used|have|getting) (?:some(?:one|body)(?: else)?|another ${A_TRADE}|a (?:different|new|mobile|local|cheaper) ${A_TRADE}|(?:my|our) (?:usual|regular))\b(?!.* to let you)`,
    String.raw`\balready (?:hired|booked|got|have|using|paid|gone|went) (?:an? |it |him |her |them |some(?:one|body)|another|in |with |to )`,
    String.raw`\b(?:booked|got|took|taken|taking) (?:it|him|her|them|the \w+)(?: booked)?(?: just)? (?:in(?:to)? (?:at|with|to)|there|to (?:an?other|the|a)) ?(?:${A_TRADE}|dealer|other)?`,
    String.raw`\banother (?:\w+ ){1,2}(?:can|will|is|has|offered|quoted|did)\b`,
    String.raw`\b(?:competitor|other (?:company|place|guy|firm|garage|salon|shop))\b.{0,30}\b(?:cheaper|less|quoted|using|sooner|could|can|squeeze)`,
    String.raw`\b(?:my|our) (?:usual|regular) (?:${A_TRADE})\b.{0,25}\b(?:back|can|is|will|came)\b`,
    String.raw`\b(?:went|going|go) (?:else ?where|somewhere else)\b`,
    String.raw`\b(?:brother|sister|cousin|friend|neighbou?r|mate|uncle|dad|father|son)(?:[- ]in[- ]law)?(?:['’]?s)? .{0,25}\b(?:is (?:coming|going|doing)|(?:gonna|going to|will|can|['’]s) (?:take care|do it|sort|fix|handle|have a look))`,
    String.raw`\bgot my \w+ done at\b`,
  ), any(String.raw`\b(?:last|before|previous(?:ly)?|used to)\b.{0,30}\?`)],
  ["sorted", any(
    String.raw`\b(?:fixed|sorted|solved|mended|repaired|unblocked) (?:it|itself|now|already|out)\b(?! but)`,
    String.raw`\b(?:it['’]?s|that['’]?s|all|been|is|got it) (?:all )?(?:been )?(?:fixed|sorted|mended|working(?: again)? now|working again)\b`,
    String.raw`\b(?:started|got it) working\b`, String.raw`\bstopped (?:leaking|making|dripping|beeping)\b`, String.raw`\b(?:went|gone) (?:off|away) (?:on its own|by itself)`,
    String.raw`\b(?:did|done|managed|fixed|doing|bled|moved|changed|cleaned|cut) .{0,22}\b(?:myself|ourselves)\b`, String.raw`\bturn(?:s|ed) out (?:it|to)\b.{0,12}\b(?:was|just|be)\b`,
    String.raw`\b(?:no longer|don['’]?t|do not|won['’]?t be|don['’]?t think (?:i|we)) need(?:ing)?\b(?!.{0,20}\b(?:until|till|yet)\b)(?!.*\?)`, String.raw`\bno (?:more )?(?:need|\w+ needed)\b(?! to)`,
    String.raw`\b(?:it['’]?s|all|she['’]?s all|he['’]?s all|we['’]?re all) (?:good|fine|okay|ok)(?: now)?\b(?! (?:for|with|on|to|but|at))`, String.raw`\blandlord (?:is|has|will) (?:deal|sort|send|tak)`,
    String.raw`\b(?:did|does) the trick\b`, String.raw`\bin the end\b`, String.raw`\b(?:called|been called) off\b`, String.raw`\bsold the\b`, String.raw`\bnever ?mind i\b`, String.raw`\bi just .{0,40}\bmyself\b`,
  ), any(String.raw`\bnot? (?:been )?(?:fixed|sorted|working)`, String.raw`\b(?:still|again)\b.{0,12}\b(?:leak|drip|broke)`, String.raw`\bworks? for (?:me|us)\b`, String.raw`\bbook|\bsee you\b`)],
  ["not_offered", any(
    String.raw`\b(?:you|they|you guys) (?:don['’]?t|do not|can['’]?t|only) (?:do|cover|fix|offer|come|service|take|go|groom|deliver|work|handle|serve|touch|deal|treat|sell|have any(?:one|body) who)\b(?!.*\?\s*$)(?!.*\b(?:until|till|before|at weekends?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b)`,
    String.raw`\b(?:you|they|you guys) (?:don['’]?t|do not|only|can['’]?t) .{2,40}\?.{0,40}\b(?:ok|okay|oh|shame|fair|then|lol|leave it|never ?mind|that['’]?s us)\b`,
    String.raw`\b(?:shame|pity|sorry) you don['’]?t\b`, String.raw`\bno[- ]go for you\b`, String.raw`\bnot (?:your|his|her|their) (?:line|thing|area|patch)\b`, String.raw`\b(?:isn['’]?t|aren['’]?t|not) something you\b`,
    String.raw`^(?:ah |oh |right |ok(?:ay)? |so )*no .{3,30}(?:, gotcha|\? only\b|, thanks anyway)`, String.raw`\boutside your (?:area|patch)\b`, String.raw`\btoo far (?:out )?for you\b`,
  )],
  ["price", any(
    String.raw`\btoo (?:expensive|much|pricey|dear|steep|costly)\b`, String.raw`\b(?:bit|little|rather|quite|pretty|really|so|very|that['’]?s|is) (?:expensive|pricey|steep|dear)\b`, String.raw`\b(?:steeper|pricier|dearer)\b`,
    String.raw`\b(?:can['’]?t|cannot|couldn['’]?t) (?:really |quite )?(?:afford|justify|stretch|swing)\b`, String.raw`\b(?:more|higher|steeper) than (?:i|we|the) (?:was|were|wanted|expected|thought|can|hoped|budgeted|\w+ (?:is|was) worth)`,
    String.raw`\b(?:out(?:side)? (?:of )?|outta |over |above |beyond )(?:my|our) (?:budget|price range|range)`, String.raw`\b(?:my|our) budget is (?:only|just|more like|under)?\b(?!.*\?)`,
    String.raw`\b(?:don['’]?t|haven['’]?t) (?:have|got) (?:that|the) (?:kind of |much |sort of )?(?:money|cash)`, String.raw`\bthat['’]?s a lot(?:ta)?\b`, String.raw`\bhoping for (?:under|less|cheaper|something cheaper|more like [$£\d])`,
    String.raw`\b(?:double|twice|triple) what\b`, String.raw`\bkills it\b`, String.raw`\btoo rich\b`, String.raw`\b(?:rip[- ]?off|daylight robbery|taking the (?:mick|piss))\b`, String.raw`\bcosts? more than\b`, String.raw`\bjust to (?:look|come out|turn up)\b.*\?`,
    ...near(MONEY),
  ), any(String.raw`\b(?:is|are|isn['’]?t|how) (?:it|they|that|this)\b.{0,12}\b(?:expensive|pricey)\b.*\?`, String.raw`\bnot (?:too |that )?(?:expensive|bad|much)`, String.raw`\bbook (?:me|it|us|him|her)\b`)],
  ["times", any(
    String.raw`\b(?:can['’]?t|cannot|couldn['’]?t|won['’]?t be able to) (?:make|do|manage) (?:it|that|those|them|any|either|then|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|mornings?|weekdays?|\d)`,
    String.raw`\b(?:none|neither) of (?:those|them|these|the (?:times|dates|slots))\b`, String.raw`\b(?:those|that|these|\w+day['’]?s?|slot|times?|dates?|\d(?:st|nd|rd|th)\??)(?: times?| is| are|['’]s)* (?:no good|not good|don['’]?t work|doesn['’]?t work|won['’]?t work|no use)`,
    String.raw`\b(?:can['’]?t|cannot|not going to) wait (?:that|so|until|till|two|three|a|another|\d)`, String.raw`\bcan only (?:do|make)\b`,
    String.raw`\b(?:need|needed|wanted|after) (?:it|someone|somebody|one|something) (?:for )?(?:today|tonight|now|sooner|this week|this weekend)\b(?!.*\?)`, String.raw`\btoo (?:late|far (?:away|out|off)|long)\b(?! for you)`, String.raw`\bages away\b`,
    String.raw`\bi['’]?d need an? .{0,25}${WHEN}.{0,40}\b(?:don['’]?t|no|none)\b`, String.raw`\b(?:those|the) dates? (?:are|is) all\b`, String.raw`\bnot (?:till|until) ${WHEN}.{0,3}\?`,
    ...near(WHEN),
  ), any(String.raw`\bcan['’]?t do .{2,20}\bbut\b.{0,40}\b(?:grand|fine|good|works|ok|okay|great|perfect|can|could|free|stick|book|better)\b`, String.raw`\b(?:maybe|perhaps) (?:another|after|next)\b`)],
  ["deciding", any(
    String.raw`\b(?:think|have a think|thinking|sleep|mull) (?:about|on|over) it\b`, String.raw`\bmull it over\b`, String.raw`\bhave a think\b`, String.raw`\bon the fence\b`, String.raw`\b(?:getting|get|waiting (?:for|on)|want|got|have|gathering|collecting) (?:in )?(?:a few|a couple(?: of)?|some|other|more|another|two|three)(?: more| other)* (?:quotes?|prices|estimates?)`,
    String.raw`\b(?:shopping|ringing|calling|looking|asking|phoning) (?:a)?round\b`, String.raw`\b(?:just|only) (?:looking|browsing|asking|enquiring|checking prices|curious|pricing)\b`,
    String.raw`\b(?:talk|speak|check|chat|discuss|run|ask|confirm|see what|consult|wait (?:for|on|to hear))\b.{0,22}\b(?:my|the|our|his|her|with|to|by|ask|what)?\s?(?:my |the |our )?${PEOPLE}\b`,
    String.raw`\b(?:compare|comparing)\b`, String.raw`\bnot (?:sure|certain)(?: yet| if (?:i|we) (?:want|need))`, String.raw`\bhaven['’]?t (?:decided|made up)\b`, String.raw`\b(?:weigh|weighing) (?:it |things )?up\b`, String.raw`\bbear with me\b`,
  ), any(String.raw`\b${PEOPLE}\b.{0,20}\b(?:will be|is) (?:home|there|in)\b`, String.raw`^(?:can|could|do|does|will|would|what|when|how|is|are)\b.*\?$`)],
  ["later", any(
    String.raw`\bnot (?:just |right |quite )?(?:yet|now|ready|there yet|at the moment)\b`, String.raw`\bhold(?:ing)? off\b`, String.raw`\bcan wait\b`, String.raw`\b(?:maybe|perhaps|probably) (?:after|in|next|later|when|another|down the (?:road|line))\b`, String.raw`\banother time\b`,
    String.raw`\b(?:i['’]?ll|ill|i will|we['’]?ll|let me|lemme|i['’]?d rather|then we['’]?ll)\b.{0,40}\b(?:circle back|hit you (?:back )?up|reach out|get back (?:to|in touch)|be in touch|drop you a|give you a (?:ring|call|shout|bell|text))`,
    String.raw`\b(?:i['’]?ll|ill|i will|we['’]?ll|let me|lemme|will) (?:ring|call|come|message|text|book|sort it|try)(?: you| back| again)*\b.{0,20}\b(?:when|next|after|later|once|in (?:a|the|\w+ (?:weeks?|months?)))\b`,
    String.raw`\b(?:when|once|until|till|after) (?:i|we|i['’]?m|we['’]?re|i['’]?ve|we['’]?ve)?\s?(?:get |got |have )?(?:been )?(?:paid|pay ?day|home|back|moved|saved)\b`, String.raw`\b(?:leave|put|sit on|leaving|putting|sitting on) it (?:for now|until|till|off|a bit)\b`, String.raw`\bbad time\b`, String.raw`\btoo much on\b`,
  ), any(String.raw`\b(?:working|arrived|here) (?:right )?now\b`, String.raw`^(?:can|could|do|does|will|would|what|when|how|is|are)\b.*\?$`)],
];

/** The reason in one message, or null. A question on its own is never a reason. */
export function reasonIn(said: string): WhyNot | null {
  const text = said.trim();
  for (const [reason, is, not] of RULES) if (is.test(text) && !not?.test(text)) return reason;
  return null;
}

export type Example = { conversationId: string; words: string; at: Date };
export type WhyNotReport = {
  days: number;
  /** People who got in touch, didn't book, and have been quiet for a day. */
  people: number;
  said: { reason: WhyNot; count: number; examples: Example[] }[];
  /** No reason was recognised. The newest of their last words are kept, so a reason the rules missed can still be seen. */
  didntSay: number; lastWords: Example[];
};

/** Still talking until this long after the last message. */
const QUIET_HOURS = 24, EXAMPLES = 3, LAST_WORDS = 8;

export async function whyNot(tenantId: string, days = 30, now = new Date()): Promise<WhyNotReport> {
  const since = new Date(now.getTime() - days * 86400_000), quiet = new Date(now.getTime() - QUIET_HOURS * 3600_000);
  const convos = (await db.select({ id: conversations.id, contactId: conversations.contactId, channel: conversations.channel, thread: conversations.externalThreadId, createdAt: conversations.createdAt })
    .from(conversations)
    .where(and(eq(conversations.tenantId, tenantId), gte(conversations.lastMessageAt, since), lt(conversations.lastMessageAt, quiet)))
    .orderBy(desc(conversations.lastMessageAt)).limit(2000))
    // Test calls from the voice page.
    .filter((c) => !(c.channel === "voice" && c.thread?.startsWith("browser_")));
  const report: WhyNotReport = { days, people: 0, said: [], didntSay: 0, lastWords: [] };
  if (!convos.length) return report;

  const ids = convos.map((c) => c.id), who = [...new Set(convos.map((c) => c.contactId))];
  const [inbound, booked, handed, live] = await Promise.all([
    db.select({ conversationId: messages.conversationId, body: messages.body, at: messages.createdAt }).from(messages)
      .where(and(eq(messages.tenantId, tenantId), eq(messages.direction, "inbound"), inArray(messages.conversationId, ids))).orderBy(asc(messages.createdAt)),
    // A booking they later cancelled is still one they made.
    db.select({ contactId: appointments.contactId, at: appointments.createdAt }).from(appointments)
      .where(and(eq(appointments.tenantId, tenantId), inArray(appointments.contactId, who), gte(appointments.createdAt, since))),
    db.select({ conversationId: events.conversationId }).from(events)
      .where(and(eq(events.tenantId, tenantId), eq(events.type, "escalated_to_human"), inArray(events.conversationId, ids))),
    db.select({ contactId: conversations.contactId }).from(conversations)
      .where(and(eq(conversations.tenantId, tenantId), inArray(conversations.contactId, who), gte(conversations.lastMessageAt, quiet))),
  ]);
  const lines = new Map<string, { body: string; at: Date }[]>();
  for (const m of inbound) lines.set(m.conversationId, [...(lines.get(m.conversationId) ?? []), m]);
  const skip = new Set([...booked.map((b) => b.contactId), ...live.map((l) => l.contactId)]), withStaff = new Set(handed.map((h) => h.conversationId));

  const found = new Map<WhyNot, WhyNotReport["said"][number]>();
  // Someone who got in touch twice is one person: the newest reason they gave.
  const byPerson = new Map<string, typeof convos>();
  for (const c of convos) byPerson.set(c.contactId, [...(byPerson.get(c.contactId) ?? []), c]);
  for (const [contactId, theirs] of byPerson) {
    // Booked, still talking, or with a member of staff: nothing to explain yet.
    if (skip.has(contactId) || theirs.some((c) => withStaff.has(c.id))) continue;
    const said = theirs.flatMap((c) => (lines.get(c.id) ?? []).map((l) => ({ ...l, conversationId: c.id }))).sort((a, b) => b.at.getTime() - a.at.getTime());
    if (!said.length) continue;
    report.people++;
    const hit = said.map((l) => ({ ...l, reason: reasonIn(l.body) })).find((l) => l.reason);
    if (!hit) {
      report.didntSay++;
      // "Ok thanks" tells nobody anything.
      const last = said.find((l) => l.body.trim().split(/\s+/).length > 3);
      if (last && report.lastWords.length < LAST_WORDS) report.lastWords.push({ conversationId: last.conversationId, words: clip(last.body), at: last.at });
      continue;
    }
    const row = found.get(hit.reason!) ?? { reason: hit.reason!, count: 0, examples: [] };
    row.count++;
    if (row.examples.length < EXAMPLES) row.examples.push({ conversationId: hit.conversationId, words: clip(hit.body), at: hit.at });
    found.set(hit.reason!, row);
  }
  report.said = [...found.values()].sort((a, b) => b.count - a.count);
  return report;
}

const clip = (s: string, n = 140) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
