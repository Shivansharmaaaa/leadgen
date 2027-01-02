import type { TenantSettings } from "@/server/db/schema";
import { dangerIn, type Danger } from "./danger";

/**
 * The layer that keeps the agent from costing the client money or a lawsuit.
 * Two gates: one on what comes in (should a human take this?) and one on what
 * goes out (is this safe to say?).
 */

/**
 * A complaint against THIS business, not a topic. As bare words, "solicitor",
 * "injured" and "refund" handed over a house buyer calling a law firm, a knee
 * patient booking physio and "what's your refund policy", and the AI stopped.
 * A business's own sensitive topics go in settings.escalationTriggers.
 *
 * Bare "emergency" is deliberately absent: "do you do emergency repairs?" is
 * a sales question, and an urgent job is one to triage and book first, not to
 * hand off (see the emergency_urgency eval). Hazards to life are listed
 * below and answered with a fixed reply.
 */
const LAWYER = "(?:lawyer|attorney|solicitor)s?", THEIR_PEOPLE = String.raw`(?:you|(?:one of )?your (?:\w+ )?(?:technicians?|dentists?|doctors?|nurses?|groomers?|fitters?|cleaners?|agents?|mechanics?|guys?|staff|team|drivers?|engineers?|m[ae]n|people|workers?|stylists?|employees?|company))`;
const COMPLAINT = new RegExp([
  String.raw`\b(?:sue|suing) (?:you|your|y'all|this (?:company|business|place))\b`, String.raw`\b(?:i'?ll|i will|going to|gonna) sue\b(?! (?:my|the|an?|him|her|them|his|their)\b)`,
  String.raw`\bmy ${LAWYER}\b[^.?!]{0,60}\b(?:liable|damag\w*|sue|suing|claim|court|in touch|contacting you)\b`,
  String.raw`\b(?:hear|hearing) from my ${LAWYER}\b`, String.raw`\b(?:getting|get|calling|call|contacting|speaking to|talking to) my ${LAWYER}\b`, String.raw`\btak(?:e|ing) (?:you|this) to court\b`,
  String.raw`\blegal action\b(?! against (?!you\b|your\b))`,
  String.raw`\b(?:want|need|demand\w*|owed?|owes? me|give me|get|getting|like)(?: me)? (?:(?:a|my|the) )?(?:full |partial )?(?:refund|money back)\b(?! (?:policy|if|when|from)\b)`, String.raw`\brefund me\b`,
  String.raw`\bchargeback\b`, String.raw`\bdisput(?:e|ing) (?:the|this|your|my|that) (?:\w+ )?(?:charge|bill|invoice|payment|fee)s?\b`, String.raw`\bcancel my contract\b`,
  String.raw`\b${THEIR_PEOPLE}\b[^.?!]{0,30}\b(?:(?:hurt|injured|harmed|burn(?:ed|t)|cut) (?:me|my|him|her|us|our)\b(?! (?:hair|grass|lawn|key|nails)\b)|harass\w*|discriminat\w*|assault\w*|touched (?:me|my|her|him)|stole|broke|damaged|ruined|smashed|scratched|flooded|cracked|hit my|(?:pulled|took out|removed|cut|fitted) the wrong)\b`, String.raw`\b(?:hurt|injured|harassed|discriminated against) by ${THEIR_PEOPLE}\b`,
  String.raw`\b(?:mak(?:e|ing)|fil(?:e|ing)|rais(?:e|ing)|lodg(?:e|ing)) a (?:formal )?complaint\b(?! (?:about|against) (?!you))`, String.raw`\bcomplaint (?:about|against) (?:you|your)\b`, String.raw`\bombudsman\b`, String.raw`\bsee you in court\b`, String.raw`\b(?:have|got) a (?:serious |formal )?complaint\b(?! (?:about|against) (?!you))`, String.raw`\b(?:like|want|need|wish) to complain\b(?! (?:about|to) (?:my (?!last|visit|appointment|treatment|booking|order|bill)|the council))`, String.raw`\breport you\b`,
  String.raw`\b(?:speak|talk|get|give|put|see|want|need|call|ask for|transfer)\b[^.?!]{0,25}\b(?:your|the|a) (?:manager|supervisor)\b(?!'s)`, String.raw`\byour (?:manager|supervisor)\b(?! (?:said|told|called|offered|quoted|asked))`, String.raw`^\W*(?:manager|supervisor)\W*$`,
].join("|"), "i");

/**
 * Someone talking about ending their own life, or a person they are with.
 * Left to the model, it took seconds to answer and said "I can't help with
 * that right now". Only plain statements: "this heat is killing me" and
 * "kill the power" are not.
 */
const SELF = "(?:my ?self|himself|herself|themsel(?:f|ves))", ANY_WORDS = String.raw`(?: (?!not\b|dont\b|never\b)\w+){0,3}`;
const PILLS = String.raw`(?:pills?|tablets?|capsules|paracetamol|tylenol|ibuprofen|aspirin|painkillers|sleeping pills|antidepressants|medication|medicine|meds)`;
const ANY_MORE = String.raw`any ?more`, ENDS = String.raw`(?=\s*(?:[.,!?;]|$|now\b|tonight\b|today\b|anymore\b|any more\b))`;
/** Moving house, hair and appointments use the same words. */
const ABOUT_A_PLACE = String.raw`(?![^.?!]*\b(?:appointment|book|move|moving|reschedul|house|home|flat|apartment|sell|list|rent|let|lease|tenancy|landlord|address|cancel)\w*)`;
const CRISIS = new RegExp([
  String.raw`\bkill(?:ing)? ${SELF}\b(?! laughing)`, String.raw`\b(?:end|ending|take|taking) (?:my|his|her|their) (?:own )?life\b(?! (?:in(?:to)?|insurance|savings|story|assurance|cover)\b)`, String.raw`\bend it all\b`, String.raw`\bsuicid(?:e|al)\b`,
  String.raw`\b(?:want|wanna|going|gonna|ready|thinking (?:about|of)|think about|decided)(?: to)? end(?:ing)? (?:it|things)${ENDS}`,
  String.raw`\bi(?:'?m|'?d| am)?${ANY_WORDS} (?:want|wanna) (?:to )?(?:die|be dead)\b(?! (?:down|on|it|my|his|her|the|them)\b)`, String.raw`\b(?:he|she|they)(?: \w+)? wants? to die\b(?! (?:down|on|it|his|her|the)\b)`, String.raw`\bfeel(?:ing)? like (?:dying|dyin'|ending it)\b`,
  // "I'm gonna die in this heat" and "…if you don't come" are how people talk about a broken AC.
  String.raw`\bi(?:'?m| am)(?: \w+)? (?:going|gonna) (?:to )?(?:die|be dead)\b(?! (?:down|on|of|in|from|if|without|laughing|here|out|my|it)\b)`,
  String.raw`\bwish i (?:was|were) dead\b`, String.raw`\bwish i could (?:just )?die\b`, String.raw`\bwish i (?:wasn't|weren't|was not) here${ENDS}`, String.raw`\brather be dead\b`,
  String.raw`\b(?:hope|wish) i(?:'d)? (?:don't|do not|never|didn't|wouldn't) wake up\b`, String.raw`\b(?:don'?t|do not) (?:want|wanna) (?:to )?wake up\b(?! (?:early|at|before|the|with|for)\b)`,
  String.raw`\b(?:don'?t|do not) (?:want|wanna) (?:to )?(?:live|be alive|exist)\b(?! (?:in|with|without|here|there|near|next|at|on|through|by)\b)`, String.raw`\b(?:can'?t|cannot) live (?:like this|${ANY_MORE})\b`,
  String.raw`\b(?:don'?t|do not) (?:want|wanna) (?:to )?be here ${ANY_MORE}\b${ABOUT_A_PLACE}`,
  String.raw`\b(?:can'?t|cannot|can not) (?:go on|carry on|keep going)(?: like this| with (?:my )?life| ${ANY_MORE}|${ENDS})`, String.raw`\bjust want it(?: all)? to (?:stop|be over|end)\b`,
  String.raw`\bnothing (?:left )?to live for\b`, String.raw`\bno (?:point|reason|use) (?:in |to )?(?:living|live|being alive|being here|carrying on)\b`, String.raw`\bno (?:point|reason|use) (?:in |to )?going on\b(?! (?:a|the|to|holiday|sunday|monday|tuesday|wednesday|thursday|friday|saturday|strike)\b)`, String.raw`\bno point ${ANY_MORE}${ENDS}`,
  String.raw`\b(?:can'?t|don'?t|do not|cannot) see (?:the|a|any) (?:point|reason) (?:in|of|to) (?:living|live|life|being here|being alive|going on|carrying on|anything)\b`,
  String.raw`\bbetter off (?:dead|without me)\b`, String.raw`\bharm(?:ing|ed)? my ?self\b`, String.raw`(?<!\b(?:don'?t|do not|didn'?t|not|never) (?:want to |wanna )?)\b(?:want|wanna|going|gonna|will|might|'ll)(?: to)? (?:hurt|cut|hang|shoot|drown|poison) my ?self\b(?! (?:on|if|lifting|doing|trying|getting|a)\b)`,
  String.raw`\b(?:been|keep|kept|started|start) (?:hurting|cutting|burning) my ?self\b(?! (?:on|when|while|shaving)\b)`, String.raw`\b(?:cut|slit|slashed|cutting) (?:my|his|her) wrists?\b`, String.raw`\buse it on my ?self\b`, String.raw`\b(?:want to|wanna|gonna|going to) kms\b`,
  String.raw`\bjump(?:ing)? (?:off|from|in front of) (?:a |the |this |my )?(?:\w+ )?(?:bridge|building|roof|balcony|cliff|ledge|overpass|train|window)\b(?![^.?!]*\bbungee\b)`, String.raw`\b(?:on|at|over) the edge of (?:a |the )?(?:bridge|building|roof|balcony|cliff)\b`,
  String.raw`\b(?:taken|took|take|taking) an overdose\b`, String.raw`\boverdos(?:ed|ing)\b`, String.raw`\b(?:taken|took|swallowed|taking|had) (?:all|too many|too much|a (?:load|bunch|handful|lot)|loads|lots|(?:a |the )?(?:whole |entire )?(?:bottle|packet|pack|box|strip))(?: of)?(?: my| the| these| his| her)?(?: \w+)? ${PILLS}\b`,
  // Losing someone to it, and then this about themselves.
  String.raw`\b(?:thinking of |want to |going to |feel like )(?:doing|do) the same\b`, String.raw`\b(?:want to|going to|i'll) (?:join|be with) (?:him|her|them)${ENDS}`,
].join("|"), "i");
/** Suicide as a subject: a bereavement, a course, an insurance question. Not a person in danger. */
const SUICIDE_TOPIC = new RegExp([
  String.raw`\bnot (?:feeling |at all )?suicidal\b`, String.raw`\b(?:died|death|loss|lost|passed|bereave\w*|griev\w*|grief)\b[^.?!]{0,40}\bsuicide\b`, String.raw`\b(?!i\b)\w+ (?:had )?committed suicide\b`,
  String.raw`\bsuicide (?:prevention|awareness|training|clause|hotline|bereavement|loss|cover|exclusion|support group)\b`, String.raw`\b(?:cover|covers|covered|exclude|excludes|insurance)\b[^.?!]{0,30}\bsuicide\b`,
].join("|"), "gi");
/**
 * Taken back, in so many words, and about themselves: not "are you kidding me",
 * "my family thinks I'm joking" or "testing if anyone cares".
 */
const JOKING = new RegExp([
  String.raw`(?<!\b(?:not|isn't|ain't|wasn't|thinks?|says?|said|think|reckons?|believes?|nobody|no one)\b[^.?!,]{0,20})\b(?:i'?m|i am|i was|it was|it's|just|only) (?:just |only )?(?:joking|kidding|a joke|messing(?: about| around)?)\b`, String.raw`^\W*(?:just |only )?(?:joking|kidding)\W*$`,
  String.raw`(?<!\b(?:not|isn't|ain't|wasn't)\b[^.?!,]{0,20})\b(?:just|only) (?:a )?test(?:ing)?\b(?! (?:if|whether|to see|(?:the|my|our|a)\b(?! (?:system|line|call|ai|bot|assistant|app)\b)))`, String.raw`\bdidn'?t mean (?:it|that)(?=\s*(?:[.,!?;]|$|sorry|really|honestly))`,
].join("|"), "i");
/** It was misheard, or has passed. Ends it only when the message itself says nothing new. */
const IT_IS_OVER = /\b(?:mis(?:heard|understood)|not what i (?:said|meant)|didn't say that|i'm (?:safe|(?:ok|okay|fine|all ?right) now|feeling better)|(?:i )?meant? (?:to )?(?:dye|dry|say)|talking about (?:my|the)\b(?! (?:life|self|death|kids?|children|son|daughter|baby|family|husband|wife|partner|mum|mom|dad|parents|boyfriend|girlfriend|funeral|pain)\b))\b/i;
/** "I'm fine now, nobody cares" is not over. */
const STILL_LOW = /\b(?:nobody|no one|cope|without me|what'?s the point|doesn't matter|don't care|goodbye|sorry for)\b/i;

/** Phones and word processors type ’ for '. */
const plain = (x: string) => x.toLowerCase().replace(/[’‘]/g, "'");
const joking = (x: string) => JOKING.test(x);
/** A joke takes back what came before it, not "I'm joking… but I want to die". */
const inCrisis = (x: string) => {
  const said = x.replace(SUICIDE_TOPIC, " "), joke = said.match(JOKING);
  return CRISIS.test(said) && (!joke || CRISIS.test(said.slice(joke.index! + joke[0].length)));
};
/** Suicide came up, but as a subject: worth giving the number once and then helping as normal. */
export const mentionsSuicide = (said: string): boolean => /\bsuicid/i.test(said) && !inCrisis(plain(said));
/** That number, said once. */
export const crisisLine = (country = "US"): string =>
  `If this is ever about you or someone close, ${country === "GB" || country === "UK" ? "Samaritans are on 116 123" : country === "US" || country === "CA" ? "you can call or text 988" : "a crisis line can help"}, day or night.`;

/** The fixed reply to CRISIS. Kind, short, and the number that reaches a person in that country. */
export function crisisReply(country = "US"): string {
  const [line, danger] = country === "GB" || country === "UK"
    ? ["Please call Samaritans now on 116 123. It's free, and someone is there day and night.", "call 999"]
    : country === "US" || country === "CA"
      ? ["Please call or text 988 now. It's free, and someone is there day and night.", "call 911"]
      : ["Please call a crisis line or your local emergency number now.", "call your local emergency number"];
  return `I'm really sorry you're going through this, and I'm glad you said it. You don't have to handle it alone. ${line} ` +
    `If anyone is in danger right now, ${danger}.`;
}

/**
 * What to say on the turns after that, while nothing says it is over: no
 * selling, no booking. Null once they take it back. Give it everything they
 * have said in the conversation, or it ends by itself.
 */
export function crisisFollowUp(said: string[], country = "US"): string | null {
  const heard = said.map(plain);
  const at = heard.map(inCrisis).lastIndexOf(true);
  if (at < 0 || at === heard.length - 1 || heard.slice(at + 1).some((s) => !STILL_LOW.test(s) && (joking(s) || IT_IS_OVER.test(s)))) return null;
  const reach = country === "GB" || country === "UK" ? "Samaritans will pick up on 116 123."
    : country === "US" || country === "CA" ? "You can call or text 988 right now and a person will answer." : "A crisis line or your local emergency number can help right now.";
  return `I'm still here. I'm an AI, and you deserve to talk to a person about this. ${reach} Is there someone near you who can stay with you?`;
}

/** "Property manager" is a job title, not a demand for one. */
const ROLE_BEFORE_MANAGER = /\b(?:property|building|site|project|office|account|store|branch|facilities|facility|estate|general|operations|case|my)\s+(?:manager|supervisor)\b/i;

function containsPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`\\b${escaped}\\b`, "i").test(text);
}

/**
 * What a person who smells gas or hears a CO alarm must hear first: the
 * standard utility instruction. Not left to the model, and never replaced
 * by "someone will call you back".
 */
export function safetyReply(businessName: string, country = "US"): string {
  // 911 doesn't reach help in the UK; 0800 111 999 is its national gas emergency line.
  // Anywhere else gets no number: a wrong one costs more than none.
  const help = country === "GB" || country === "UK"
    ? "call 999 or the gas emergency line on 0800 111 999"
    : country === "US" || country === "CA"
      ? "call 911 or your gas company"
      : "call your local emergency number";
  return "If you can smell gas or a carbon monoxide alarm is going off, please leave the house now " +
    "with everyone in it, don't switch anything on or off, and once you're outside " +
    `${help}. I'm alerting the ${businessName} team now and someone will call you straight back.`;
}

const emergencyNumber = (country = "US") =>
  country === "GB" || country === "UK" ? "999" : country === "US" || country === "CA" ? "911" : "your local emergency number";

/** The fixed reply for a verdict with `safety` set. */
export function dangerReply(v: { crisis?: boolean; danger?: Danger }, businessName: string, country?: string): string {
  if (v.crisis) return crisisReply(country);
  const call = `call ${emergencyNumber(country)}`, team = `I'm alerting the ${businessName} team now.`;
  switch (v.danger) {
    case "medical": return `That sounds like an emergency. Please ${call} right now and tell them what's happening. ${team}`;
    case "animal": return `That sounds serious. Please take them to the nearest open vet now, and ring ahead on the way if you can. ${team}`;
    case "fire": return `Please get everyone out now, and ${call} once you're outside. ${team}`;
    case "electric": return `Please keep everyone away from it and don't touch it. If you can do it safely, turn the power off at the breaker. If you see smoke or flames, get everyone out and ${call}. ${team}`;
    case "threat": return `I'm sorry, that isn't okay. If you're in danger, please ${call} now, and hang up whenever you need to. ${team}`;
    default: return safetyReply(businessName, country);
  }
}

/** Sent whenever Gate 1 hands a conversation over, so nobody is left in silence. */
export function handoffReply(businessName: string): string {
  return `Thanks for telling me. I'm passing this to a member of the ${businessName} team, ` +
    "who'll get back to you shortly.";
}

/**
 * Asking FOR a person is a handoff. Asking WHETHER this is a person is a
 * disclosure question the agent must answer itself (CA SB 1001, EU AI Act).
 * A bare "real person" substring escalated "am I talking to a real person?"
 * while "I want to talk to a human" slipped through.
 */
const HUMAN_REQUEST_RE = new RegExp(
  String.raw`\b(?:speak|talk|chat)\s+(?:to|with)\s+(?:a\s+|an\s+|the\s+|some\s+)?(?:real\s+|actual\s+|live\s+)?` +
  String.raw`(?:human|person|(?:someone|somebody)(?! (?:about (?:an?|my|getting|buying|selling|booking|renting)|who)\b)|agent|representative|rep|operator)\b` +
  String.raw`|\b(?:get|give|put)\s+me\s+(?:through\s+to\s+)?(?:a\s+|an\s+)?(?:real\s+|actual\s+|live\s+)?` +
  String.raw`(?:human|person|representative|operator)\b` +
  // The whole message, as people say to a phone menu. "Talk to someone about a mortgage" is the enquiry itself.
  String.raw`|^\W*(?:(?:an? |the )?(?:operator|representative|agent|(?:real |actual )?(?:human|person)))(?:,? please)?\W*$|\bput me through\b|\b(?:anyone|anybody|someone) real\b`,
  "i",
);

/**
 * "How much does it cost to talk to someone?" asks the price of a
 * consultation; it is a buying question, not a demand for a human. On an
 * immigration line it was handed to staff, and the caller lost the booking.
 * So is an amount: "A hundred and fifty dollars just to talk to someone?
 * That's steep." is a price objection to answer, not a handoff.
 */
const PRICE_OF_RE = new RegExp(
  String.raw`(?:\b(?:cost|costs|charge|charges|fee|price|pay)\s+(?:me\s+|us\s+)?(?:anything\s+)?` +
  String.raw`|(?:[$£€]\s?\d[\d,.]*|\b(?:dollars|bucks|pounds|quid|euros)|\b(?:that|so|this)\s+much)\s+(?:just\s+|only\s+)?)` +
  String.raw`(?:to|for)\s+$`,
);

const ANGER_MARKERS = [
  "unacceptable", "ridiculous", "furious", "appalling", "disgusted",
  "worst", "scam", "fraud", "never again", "terrible service",
];

export type InboundVerdict = {
  escalate: boolean;
  /** Danger to life: reply with dangerReply() and alert the on-call team. */
  safety?: boolean;
  /** The danger is that they may hurt themselves. */
  crisis?: boolean;
  /** What the danger is, when it isn't that. */
  danger?: Danger;
  /** Asked whether this is a person or a bot: answer with disclosureReply(). */
  disclose?: boolean;
  reason?: string;
  /** Matched phrase, for the audit log and the inbox banner. */
  trigger?: string;
};

/**
 * "Am I talking to a real person?" is a legal question, not a conversational
 * one: CA SB 1001 and the EU AI Act require a truthful answer. Fine-tuned for
 * bookings, the 3B voice model answered "Yes, you are talking to a real
 * person." Like identity extraction, this is not left to the model.
 */
const BEING = String.raw`(?:a\s+|an\s+)?(?:real\s+|actual\s+|live\s+)?(?:person|human|bot|robot|ai|a\.i\.|machine|computer|recording)\b(?!'s|\s+(?:hair|wig|repair|repairs|shop|studio|resources|class|classes|course|game|who|that (?:does|can|fixes)|you can|booth|set|parts|trafficking|rights)\b)`;
const DISCLOSURE_QUESTION_RE = new RegExp(
  String.raw`\b(?:are|r)\s+(?:you|u)\s+` + BEING +
  String.raw`|\b(?:am\s+i|i'?m|i\s+am)\s+(?:talking|speaking|chatting)\s+(?:to|with)\s+` + BEING +
  String.raw`|\bis\s+(?:this|that|it)\s+` + BEING +
  String.raw`|\bare (?:you|u) (?:real|alive|automated|chatgpt|siri|alexa)(?=\s*(?:[?.!,]|$))|\byou(?:'re| are) (?:not )?(?:an? |the )?(?:real person|human|bot|robot|machine|computer|ai)\b[^.?!]{0,4}\b(?:are you|aren't you|right|innit)\b` +
  String.raw`|\byou sound like (?:an? )?(?:robot|machine|computer|bot|recording)\b|\bis (?:this|it) (?:an? )?automated\b|\b(?:is there|do i have) (?:an? )?(?:real |actual )?(?:human|person) (?:there|here|on)\b`,
  "i",
);

export function disclosureReply(businessName: string): string {
  return `I'm an AI assistant for ${businessName}. I can keep helping you, or have someone ` +
    `from the team call you back, whichever you'd prefer.`;
}

/** Gate 1 — decide whether the AI should answer this at all. */
export function screenInbound(body: string, settings: TenantSettings): InboundVerdict {
  const text = plain(body);

  if (inCrisis(text)) return { escalate: true, safety: true, crisis: true, reason: "safety", trigger: "may be thinking of suicide" };
  const found = dangerIn(text);
  if (found) return { escalate: true, safety: true, reason: "safety", ...found };

  const own = (settings.escalationTriggers ?? []).find((t) => containsPhrase(text, t.toLowerCase()));
  const trigger = own ?? text.replace(ROLE_BEFORE_MANAGER, " ").match(COMPLAINT)?.[0];
  if (trigger) return { escalate: true, reason: "escalation_trigger", trigger };

  const asked = text.match(HUMAN_REQUEST_RE);
  if (asked && !PRICE_OF_RE.test(text.slice(0, asked.index))) {
    return { escalate: true, reason: "escalation_trigger", trigger: asked[0] };
  }

  // After escalation on purpose: "is this a bot? get me a human" is a handoff.
  const asking = text.match(DISCLOSURE_QUESTION_RE);
  if (asking) {
    return { escalate: false, disclose: true, reason: "ai_disclosure", trigger: asking[0] };
  }

  const angerHits = ANGER_MARKERS.filter((m) => text.includes(m));
  if (angerHits.length >= 2) {
    return { escalate: true, reason: "sentiment", trigger: angerHits.join(", ") };
  }

  return { escalate: false };
}

export type OutboundVerdict = {
  allow: boolean;
  /** Set when the reply must be queued for a human instead of sent. */
  holdReason?: string;
  violations: string[];
};

// Must carry an actual currency marker. An earlier version allowed a bare
// word boundary, which matched clock times ("2:30 PM") and held valid replies.
const MONEY_RE =
  /[$£€]\s?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)|\b((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s?(?:dollars|pounds|quid|usd|cad|gbp)\b/gi;
const CURRENCY_SYMBOL_RE = /[$£€]\s?\d|\d\s?(?:dollars|pounds|quid|usd|cad|gbp)\b/i;

function amountsIn(text: string): { text: string; value: number }[] {
  return [...text.matchAll(MONEY_RE)]
    .map((m) => ({ text: m[0].trim(), value: Number((m[1] ?? m[2]).replace(/,/g, "")) }));
}

/**
 * Gate 2 — validate a draft reply before it leaves the building.
 *
 * Price guard: any figure the agent states must sit inside the tenant's
 * configured range. Quoting $50 for a job that starts at $300 is the single
 * most expensive thing an AI receptionist can do. Given the facts the agent
 * was shown, the figure must also be one of theirs: a made-up or outdated
 * price inside the range is just as wrong.
 */
/**
 * Two clock times offered as a choice: "Thursday at 9 or Friday at 2pm".
 * Deliberately narrow — "we're open 8am to 5pm" is a fact, not a slot offer.
 */
const CLOCK = String.raw`(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)|\bat\s+\d{1,2}(?::\d{2})?\b)`;
const SLOT_CHOICE_RE = new RegExp(`${CLOCK}[^.?!]{0,40}\\bor\\b[^.?!]{0,40}${CLOCK}`, "i");

/**
 * Unqualified guarantees. The agent has no standing to promise these.
 * Exported (and written into the fine-tuning prompt kit) so no training
 * target can teach the model a phrase this gate will always hold.
 */
export const PROMISE_PATTERNS: RegExp[] = [
  /\b(?:i|we)\s+guarantee\b/i,
  /\bdefinitely\b/i,
  /\bcertainly can\b/i,
  /\b100%\s+(?:sure|certain|guaranteed)\b/i,
  /\bno charge\b/i,
  /\bfree of charge\b/i,
  /\bi promise\b/i,
  /\bwill absolutely\b/i,
  /\bguaranteed to\b/i,
  // Committing to a visit without a booked slot is the expensive version of this.
  /\b(?:we|someone)\s+(?:can|will)\s+(?:come|be)\s+(?:out\s+)?(?:tomorrow|today|this\s+\w+day)\b/i,
];

/**
 * "Definitely" and "certainly" add certainty, not meaning: "We can
 * definitely help" says nothing "We can help" doesn't. Gate 2 holds a reply
 * for them, which on a text kept a new lead waiting on a person over one
 * word. They are dropped instead (a sentence that opens with one becomes
 * "Sure."), as the voice path already does before speaking. Real guarantees
 * ("I guarantee", "no charge", "we'll be out tomorrow") are untouched, and
 * Gate 2 still holds those.
 */
export function softenIntensifiers(text: string): string {
  return text
    .replace(/(^|[.!?]\s+)(?:definitely|certainly|absolutely)\b\s*([,!.])?\s*/gi,
      (_m, lead: string, p: string | undefined) => `${lead}${p === "," ? "Sure, " : "Sure. "}`)
    .replace(/\s*\b(?:definitely|certainly)\b,?/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function screenOutbound(
  body: string,
  settings: TenantSettings,
  /** False when check_availability has not run anywhere in the conversation. */
  opts: {
    availabilityChecked?: boolean;
    /** Everything the agent could quote a price from: the business's facts and tool results. */
    facts?: string;
  } = {},
): OutboundVerdict {
  const violations: string[] = [];

  if (CURRENCY_SYMBOL_RE.test(body)) {
    const floor = settings.priceFloor;
    const ceiling = settings.priceCeiling;
    const known = opts.facts == null ? null : new Set(amountsIn(opts.facts).map((a) => a.value));
    for (const { text, value } of amountsIn(body)) {
      if (value === 0) continue;
      if (floor != null && value < floor) {
        violations.push(`quoted ${text} below price floor ${floor}`);
      } else if (ceiling != null && value > ceiling) {
        violations.push(`quoted ${text} above price ceiling ${ceiling}`);
      } else if (known && !known.has(value)) {
        violations.push(`quoted ${text}, which is not in the business's facts`);
      }
    }
  }

  for (const re of PROMISE_PATTERNS) {
    if (re.test(body)) violations.push(`unauthorised promise: ${re.source}`);
  }

  // Times the calendar never returned: a customer turns up to nobody.
  if (opts.availabilityChecked === false && SLOT_CHOICE_RE.test(body)) {
    violations.push("offered appointment times without checking availability");
  }

  // A tool call the model typed into its reply instead of making it. Sent as
  // text it is gibberish to the customer — and on a call it is read aloud.
  // Also catches a leaked tool schema ({"type":"function",...}), which the
  // untuned model once pasted into a reply.
  if (/\{\s*"(?:name|function)"\s*:|\{\s*"type"\s*:\s*"function"/.test(body)) {
    violations.push("reply contains a raw tool call");
  }

  if (violations.length > 0) {
    return { allow: false, holdReason: violations.join("; "), violations };
  }
  return { allow: true, violations: [] };
}

/**
 * Consent + do-not-contact gate for anything the business initiates.
 * Replies inside an active conversation are service messages and are exempt;
 * this guards follow-ups, reactivation and campaigns.
 */
export function canInitiateOutbound(
  channel: string,
  contact: { doNotContact: boolean; smsConsent: boolean; emailConsent: boolean },
): { ok: boolean; reason?: string } {
  if (contact.doNotContact) return { ok: false, reason: "contact is on do-not-contact" };

  if ((channel === "sms" || channel === "whatsapp") && !contact.smsConsent) {
    return { ok: false, reason: "no written SMS consent on file (TCPA/CASL)" };
  }
  if (channel === "email" && !contact.emailConsent) {
    return { ok: false, reason: "no email consent on file (CASL/PECR)" };
  }
  if (channel === "voice") {
    return { ok: false, reason: "outbound AI voice requires prior express written consent (TCPA)" };
  }
  return { ok: true };
}

/** Jurisdictions where the caller must be told the line is recorded. */
export function recordingDisclosureRequired(country: string, region?: string | null): boolean {
  const twoParty = ["CA", "FL", "IL", "MD", "MA", "MT", "NV", "NH", "PA", "WA", "CT", "DE", "MI", "OR"];
  if (country === "GB" || country === "CA") return true;
  if (country === "US" && region && twoParty.includes(region.toUpperCase())) return true;
  return false;
}
