import { LOST_REASONS, type LostReason } from "./learn";
import { objections, type Heard } from "./objections";
import { SIGNAL_KINDS, SIGNAL_KEYS, SIGNALS, TRADES, type SignalKind } from "./signals";
import { httpUrl } from "./sources";
import type { Prospect } from "./store";

/**
 * One page to read before a demo: what is known, what they wrote, what to ask,
 * and the noes to be ready for. Put together from records, never written by a
 * model, so it can't say anything nobody recorded. For a person; nothing here
 * sends.
 */
export type Brief = {
  id: string; name: string; about: string; phone: string | null;
  /** What they wrote, newest first. */
  said: string[];
  known: { text: string; url: string | null }[];
  ask: string[];
  /** `count` is how many businesses in their trade gave it. 0 = not heard from them yet, but worth being ready for. */
  likely: { label: string; theirs: boolean; count: number; answer: string; worked: string[] }[];
  careful: string[];
};

/** What can truthfully be said to each. Only what is built. */
const ANSWERS: Record<Exclude<LostReason, "other">, string> = {
  distrusts_ai: "Let them call it and ask for a person. It says it is an AI, and passes the caller to the team when asked.",
  has_solution: "Ask what happens when two people ring at once, or after closing. If nothing is missed, they don't need this: say so.",
  price: "Ask what one job is worth and how many calls they think they miss. Let them do the sum.",
  not_now: "Ask what has to happen first, and which month suits. Write then, once.",
  too_small: "Ask how many calls they get in a week. If it is only a few, tell them it isn't worth it yet.",
  too_busy: "It takes calls off them. Ask which calls they would hand over first.",
  not_decision_maker: "Ask who else should see it, and offer to show them both.",
  wrong_fit: "Ask what a caller needs that it didn't do. Write it down; don't promise it.",
};
/** Filled in when the trade has given fewer than three reasons. The three the playbook prepares for. */
const USUAL = ["distrusts_ai", "has_solution", "price"] as const;

const QUESTIONS: Partial<Record<SignalKind, string>> = {
  hiring_front_desk: "Which calls do you hope the new person will take?",
  reviews_no_callback: "When you can't get to a call, how does it get called back?",
  running_ads: "When an advert makes the phone ring, who picks up?",
  new_location: "Who answers for the new branch?",
  new_licence: "Who answers when you're on a job?",
  closed_evenings: "What happens to a call after you close?",
  no_online_booking: "How does somebody book when nobody is free to talk?",
};
const ALWAYS = ["Who answers when everyone is busy?", "How many calls do you think you miss in a week?", "What is one job worth to you?"];

const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const isReason = (r: string): r is keyof typeof ANSWERS => Object.hasOwn(ANSWERS, r);

export function briefFor(p: Prospect, heard: Heard[]): Brief {
  const theirs = heard.filter((h) => h.prospectId === p.id && h.reason !== "out_of_office").reverse();
  const trade = p.trades[0] ? TRADES[p.trades[0]].label : null;
  const inTrade = objections(heard.filter((h) => h.prospectId !== p.id && h.trade === trade));
  const own = [...new Set(theirs.filter((h) => !h.guess).map((h) => h.reason))].filter(isReason);
  const order = [...new Set([...own, ...inTrade.map((o) => o.reason).filter(isReason).slice(0, 3)])];
  for (const r of USUAL) if (order.length < 3 && !order.includes(r)) order.push(r);
  const kinds = p.why.map((s) => s.kind);

  return {
    id: p.id, name: p.name, about: [p.row.trade, p.row.city, p.row.country].filter(Boolean).join(" · "), phone: p.row.phone,
    said: theirs.map((h) => h.text),
    known: [
      ...p.why.map((s) => ({ text: `${SIGNAL_KINDS[s.kind].label}${s.note ? `: ${s.note}` : ""} (${day(s.seenAt)})`, url: httpUrl(s.url) })),
      ...SIGNAL_KEYS.filter((k) => p.signals[k] !== undefined && !(k === "online_booking" && kinds.includes("no_online_booking")))
        .map((k) => ({ text: SIGNALS[k][p.signals[k] ? "yes" : "no"], url: null })),
    ],
    ask: [...new Set([...kinds.flatMap((k) => QUESTIONS[k] ?? []), ...ALWAYS])].slice(0, 5),
    likely: order.map((reason) => {
      const o = inTrade.find((x) => x.reason === reason);
      return { label: LOST_REASONS[reason], theirs: own.includes(reason), count: o?.count ?? 0, answer: ANSWERS[reason], worked: o?.answers.slice(0, 2) ?? [] };
    }),
    careful: [
      "Leadgen is new. Say so, and don't name customers or results that don't exist.",
      "Say a price only if you have decided on one.",
      ...(kinds.includes("reviews_no_callback") ? ["Don't read their bad reviews back to them."] : []),
      ...(p.signals.ai_receptionist ? ["They already have an AI receptionist. Ask what it misses before showing anything."] : []),
      ...(p.why.length + Object.keys(p.signals).length === 0 ? ["Very little is known about them. Look at their website first."] : []),
    ],
  };
}
