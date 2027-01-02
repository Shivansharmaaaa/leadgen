import { readTrades, TRADE_KEYS, TRADES } from "./signals";

/**
 * Ways for a person to approach a prospect, with a draft for each.
 *
 * Nothing here sends or dials. The evidence and the ranking are in
 * docs/OUTREACH_PLAYBOOK.md; the law is section 12.0 of docs/MASTER_PROMPT.md.
 */
export type Play = {
  id: string;
  version: number;
  name: string;
  /** `trades` are keys of TRADES, or "other" for a field with no name there. */
  fits: { trades?: string[]; countries: ("US" | "CA" | "GB")[]; signals?: string[] };
  channel: "email" | "human_call" | "in_person" | "community" | "video" | "partner" | "inbound";
  steps: string[];
  draft: (p: { business: string; city?: string; signal?: { kind: string; text: string } }) => string;
  lawful: Partial<Record<"US" | "CA" | "GB", string>>;
  source: string;
};

/** Imported names can hold newlines, which would break up a draft. Markup is left as typed: a draft is plain text. */
const line = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 80);

const FOOTER = `[YOUR NAME], Leadgen
[POSTAL ADDRESS]
This is a sales email. Reply "no" and I won't write again.`;

const EMAIL_LAW = {
  US: "CAN-SPAM covers business email: true sender and subject, say it is a sales email, postal address, opt-outs honoured within 10 business days.",
  CA: "CASL: only with implied consent on record. Save the page where the business published the address, check it has no \"no unsolicited email\" notice, and note why the message fits that person's role.",
  GB: "PECR: only a Ltd, PLC or LLP, checked on Companies House. Never a sole trader or ordinary partnership. Give a working opt-out and keep a legitimate-interests assessment.",
};
const CALL_LAW = {
  US: "A person dials and speaks, never an AI voice or a recording. Most sales calls to a business are exempt from the federal Do Not Call rules, but check mobile numbers and state rules. Stop when asked.",
  CA: "A person dials and speaks, never an AI voice or a recording. Register with the National DNCL operator first, even for business-only calls, and keep your own do-not-call list.",
  GB: "A person dials and speaks, never an AI voice or a recording. Screen the number against both TPS and CTPS first, and keep your own do-not-call list.",
};
const VISIT_LAW = {
  US: "Ask the manager before you talk to customers, and respect any no-soliciting sign.",
  CA: "Ask the manager before you talk to customers, and respect any no-soliciting sign.",
  GB: "Ask the manager before you talk to customers, and respect any no-cold-callers sign.",
};
const POST_LAW = {
  US: "Follow the group's own promotion rules and say that you built the product.",
  CA: "Follow the group's own promotion rules and say that you built the product.",
  GB: "Follow the group's own promotion rules and say that you built the product.",
};

const HOME = TRADE_KEYS.filter((k) => TRADES[k].home);
const NOT_HOME = [...TRADE_KEYS.filter((k) => !TRADES[k].home), "other"];

// `signal.text` is the researcher's raw evidence and can hold a bad review, so no draft repeats it.
export const PLAYS: Play[] = [
  {
    id: "hiring_front_desk", version: 2, name: "Cover the phones while they hire",
    fits: { countries: ["US", "CA", "GB"], signals: ["hiring_front_desk"] },
    channel: "email",
    steps: [
      "Open the job post and check it is still live and under 30 days old.",
      "Find the business's general address on its own site. Don't use the address for job applications.",
      "Edit the draft, get it approved, and send it yourself from your own mailbox.",
      "Follow up once after four working days, then stop.",
    ],
    draft: ({ business }) => `Subject: Phones at ${line(business)} while you hire

Hi,

I saw that ${line(business)} is hiring for the front desk. I built Leadgen, an AI front desk that answers calls, asks what they need, and books it or passes the caller to your team. It says it's an AI.

It's new, and I'm looking for the first few businesses to try it. It could cover calls nobody can get to while you hire. It isn't meant to replace that person.

Could I show you in 10 minutes this week?

${FOOTER}`,
    lawful: EMAIL_LAW,
    source: "https://www.leadgrow.ai/playbooks/hiring-based-campaigns",
  },
  {
    // Home repair, pet grooming and dry cleaning are named by Google; car repair and nail salons by the press. There is no full list.
    id: "google_call_check", version: 2, name: "Is the business ready for Google's AI calls?",
    fits: { trades: ["hvac", "plumbing", "electrical", "car_repair", "pets", "salon"], countries: ["US"], signals: ["closed_evenings", "no_online_booking"] },
    channel: "email",
    steps: [
      "Skip Indiana, Louisiana, Minnesota, Montana and Nebraska: Google's help page says these calls don't run there.",
      "Search Google for their kind of business near them, and look for the offer to have AI check prices. If it isn't there, use another approach. Google publishes no full list of fields.",
      "Check the public Google profile by hand: are the hours, services and phone number right?",
      "Write the one-page check before you offer it. Include how to turn the calls off.",
      "Don't say Leadgen handles Google's calls until you have tested one.",
      "Edit the draft, get it approved, and send it yourself.",
    ],
    draft: ({ business }) => `Subject: Google's automated calls to ${line(business)}

Hi,

Google can now phone some local businesses in the US for its users, to ask about prices and open appointments. Yours is a kind it can call. If nobody picks up, it can't get an answer from you.

I made you a free one-page check: what your Google profile says today, and where to turn those calls on or off.

I build Leadgen, a new AI front desk for local businesses, which is why I looked into this.

Shall I send you the page?

${FOOTER}`,
    lawful: { US: EMAIL_LAW.US },
    source: "https://support.google.com/business/answer/16190256?hl=en",
  },
  {
    id: "private_demo", version: 2, name: "A private demo made for one business",
    fits: { countries: ["US", "CA", "GB"], signals: ["running_ads", "no_online_booking"] },
    channel: "email",
    steps: [
      "Make the recording first, using only facts from the business's own public site. You play the caller.",
      "Open the recording with \"This is a demo\". Keep it private and under 90 seconds.",
      "Listen to all of it. Don't offer it if the AI gets a fact wrong.",
      "Edit the draft, get it approved, and send it yourself. Delete the recording if they say no.",
    ],
    draft: ({ business, signal }) => `Subject: A short demo made for ${line(business)}

Hi,

${signal?.kind === "running_ads" ? "I saw your ads, so new callers must matter. " : ""}I built Leadgen, an AI front desk that answers calls, asks what they need, and books it or passes the caller to your team.

I made a short recording of it answering a practice call for you, using only what's on your website. It's labelled as a demo and isn't published.

Leadgen is new, so I'd value a straight opinion from someone who runs a business like yours.

Would you like me to send the recording?

${FOOTER}`,
    lawful: EMAIL_LAW,
    source: "https://www.profitablefounder.xyz/blog/door-to-door-saas-sales",
  },
  {
    id: "after_hours_call", version: 2, name: "A founder's call about after-hours cover",
    fits: { countries: ["US", "CA", "GB"], signals: ["closed_evenings", "reviews_no_callback"] },
    channel: "human_call",
    steps: [
      "You call, in their working hours. Avoid the first hour of the day and days with severe weather.",
      "Say who you are and that it's a sales call in the first sentence.",
      "Ask the question, then listen. Don't bring up their reviews.",
      "Write down the answer. If they say no, mark them do_not_contact.",
    ],
    draft: ({ business }) => `Hi, it's [YOUR NAME] from Leadgen. This is a sales call, and I'll be quick. Is this a bad time?

Who picks up for ${line(business)} when everyone's busy, or after you close?

[LISTEN]

I built an AI front desk that answers those calls, asks what they need, and books it or passes the caller to you. It tells callers it's an AI. It's new, and I'm looking for the first few businesses to try it.

Could I show you in 10 minutes this week?`,
    lawful: CALL_LAW,
    source: "https://gettradavox.com/research/after-hours-calls",
  },
  {
    id: "new_location", version: 2, name: "Call about a new branch's phones",
    fits: { countries: ["US", "CA", "GB"], signals: ["new_location"] },
    channel: "human_call",
    steps: [
      "Confirm the new branch on the business's own site or news page.",
      "You call the main office and ask for whoever set up the new branch.",
      "Say it's a sales call, ask the question, then listen.",
      "Write down the answer. If they say no, mark them do_not_contact.",
    ],
    draft: ({ business, city }) => `Hi, it's [YOUR NAME] from Leadgen. This is a sales call, and I'll be quick.

I saw that ${line(business)} has opened a new branch${city ? ` in ${line(city)}` : ""}. Who answers the phone for it when the team's busy?

[LISTEN]

I built an AI front desk that picks up, asks what they need, and books it or passes the caller to your team. It tells callers it's an AI. It's new, and I'm looking for the first few businesses to try it.

Could I show you in 10 minutes this week?`,
    lawful: CALL_LAW,
    source: "https://lead-scorer.com/blog/how-founders-get-first-customers-2026",
  },
  {
    id: "new_licence", version: 2, name: "Call a newly licensed contractor",
    fits: { trades: ["hvac", "plumbing", "electrical"], countries: ["US"], signals: ["new_licence"] },
    channel: "human_call",
    steps: [
      "Use a state's own open licence data, and check its terms allow sales use.",
      "Skip renewals and owners who already run another firm.",
      "Check the number: a new owner's phone is often a personal mobile. Skip it if it's on the Do Not Call Registry.",
      "You call, say it's a sales call, ask the question, then listen.",
    ],
    draft: ({ business }) => `Hi, it's [YOUR NAME] from Leadgen. This is a sales call, and I'll be quick.

I saw in the state's public records that ${line(business)} was licensed recently. Congratulations. Who answers the phone when you're on a job?

[LISTEN]

I built an AI front desk that picks up, asks what they need, and books it or passes the caller to you. It tells callers it's an AI. It's as new as your licence, so I'm looking for a few businesses to try it and tell me what's wrong with it.

Could I show you in 10 minutes this week?`,
    lawful: { US: CALL_LAW.US },
    source: "https://data.wa.gov/Labor/L-I-Contractor-License-Data-General/m8qx-ubtq",
  },
  {
    id: "trade_counter", version: 2, name: "Meet owners at the trade counter",
    fits: { trades: HOME, countries: ["US", "CA", "GB"] },
    channel: "in_person",
    steps: [
      "Ask the branch manager for a quiet hour when you may stand near the counter, or go to a local trade association meeting.",
      "Bring a tablet with one recorded call, and a one-page handout.",
      "Ask how they handle calls on a job before you show anything.",
      "Offer a demo with their own details. Write down who said yes to a follow-up, and how they want to hear from you.",
    ],
    draft: () => `Hi, I'm [YOUR NAME]. I'm building an AI front desk for the trades, and I'm here to learn how people handle their phones.

When you're on a job and the phone rings, what happens?

[LISTEN]

Here's a one-minute recording of it taking a call. It says it's an AI, asks what they need, and books it or passes the caller to you. It's new, and I'm looking for the first few businesses to try it.

Want me to set one up with your details, so you can try to trip it up?`,
    lawful: VISIT_LAW,
    source: "https://www.profitablefounder.xyz/blog/door-to-door-saas-sales",
  },
  {
    id: "quiet_visit", version: 1, name: "Visit when they're quiet",
    fits: { trades: NOT_HOME, countries: ["US", "CA", "GB"] },
    channel: "in_person",
    steps: [
      "Check their opening hours and go at a quiet time, such as mid-morning midweek. Skip businesses with no public premises: look for a local owners' association meeting instead.",
      "Ask for the owner or manager. If a customer is waiting, leave and come back.",
      "Bring a tablet with one recorded call for their kind of business, and a one-page handout.",
      "Ask how they handle calls before you show anything. Write down who said yes to a follow-up, and how they want to hear from you.",
    ],
    draft: ({ business }) => `Hi, I'm [YOUR NAME]. I'm building an AI front desk for local businesses, and I'm here to learn how people handle their phones. Is this a bad time?

When you're with a customer and the phone rings at ${line(business)}, what happens?

[LISTEN]

Here's a one-minute recording of it taking a call. It says it's an AI, asks what they need, and books it or passes the caller to you. It's new, and I'm looking for the first few businesses to try it.

Want me to set one up with your details, so you can try to trip it up?`,
    lawful: VISIT_LAW,
    source: "https://www.profitablefounder.xyz/blog/door-to-door-saas-sales",
  },
  {
    id: "local_partner", version: 2, name: "Ask a local agency for one introduction",
    fits: { countries: ["US", "CA", "GB"] },
    channel: "partner",
    steps: [
      "List ten small agencies whose own sites show work for local businesses like these.",
      "Check that each one doesn't already sell an AI receptionist.",
      "Edit the draft, get it approved, and send it yourself.",
      "Agree any commission in writing before the first introduction. The agency must tell its client about it.",
    ],
    draft: ({ business }) => `Subject: Calls your local clients don't get to

Hi,

I saw that ${line(business)} works with local businesses. I built Leadgen, an AI front desk that answers their calls, asks what they need, and books it or passes the caller to the team.

It's new, and I'm looking for the first few businesses to try it. If you have a client who says leads go unanswered, I'd set it up with them myself and share what we both learn.

Is there one client you'd be comfortable introducing me to?

${FOOTER}`,
    lawful: EMAIL_LAW,
    source: "https://www.voice-dash.com/blog/voice-ai-reseller-program",
  },
  {
    id: "community_answer", version: 2, name: "Ask an owners' group before posting",
    fits: { countries: ["US", "CA", "GB"] },
    channel: "community",
    steps: [
      "Read the group's current rules. Many owners' groups ban promotion or only admit people in the business.",
      "Spend a week answering questions you know about, with no link and no mention of Leadgen.",
      "Ask a moderator before you post anything about the product. Take a no as final.",
      "If they agree, say in the first line that you built it.",
    ],
    draft: () => `Hi, I'm [YOUR NAME]. I'm a developer, and I'm building an AI front desk for businesses like yours. It's new.

I'd like to ask owners in the group how they handle calls when they're busy, and share a summary of the answers with everyone. I'd say up front that I'm building a product, and I wouldn't post a link.

Would that be allowed under your rules?`,
    lawful: POST_LAW,
    source: "https://www.threadotter.com/subreddit-rules/hvac",
  },
];

/**
 * Plays that suit a prospect, most specific first: a matching signal beats a
 * matching kind of business, and ties keep the order above. A country without a rule on
 * file gets nothing, because we don't know what's allowed there.
 */
export function playsFor(p: { trade: string; country: string; signals: string[] }): Play[] {
  const known: string[] = readTrades(p.trade), trades = known.length ? known : ["other"];
  const score = ({ fits }: Play) => (fits.signals ? 2 : 0) + (fits.trades ? 1 : 0);
  return PLAYS
    .filter(({ fits, lawful }) =>
      fits.countries.some((c) => c === p.country && lawful[c])
      && (!fits.trades || fits.trades.some((t) => trades.includes(t)))
      && (!fits.signals || fits.signals.some((s) => p.signals.includes(s))))
    .sort((a, b) => score(b) - score(a));
}
