import { asc, eq } from "drizzle-orm";
import { db, prospectOutcomes, prospectReplies, prospects } from "@/server/db";
import { foldOutcomes, type State } from "./learn";
import { isLost, newWords, nextStep, readReply, REASONS, type Ask, type Reason } from "./replies";
import { readTrades, TRADES } from "./signals";
import { recordOutcome } from "./store";

/**
 * What prospects say when they say no: each reason, how often, from which
 * trades, and the answers that still led to a demo. Nothing here sends, and
 * what it suggests is for a person to approve.
 */

/* ── keeping a reply ────────────────────────────────────────────────────── */

const SOURCE = "reply";
type Saved = typeof prospectReplies.$inferSelect;

/**
 * Reads a reply, keeps it, and moves the prospect: stopped for good, a reason
 * why not, or waiting for an answer. Null when that mail was kept before, or
 * the prospect isn't in the list.
 */
export async function keepReply(r: {
  prospectId: string; text: string; subject?: string; messageId?: string; receivedAt?: Date;
}, o: { ask?: Ask } = {}): Promise<Saved | null> {
  const prospect = await db.query.prospects.findFirst({ where: eq(prospects.id, r.prospectId) });
  if (!prospect) return null;
  const receivedAt = r.receivedAt ?? new Date();
  const read = await readReply(r.text, { subject: r.subject, now: receivedAt, country: prospect.country, ask: o.ask });
  const before = await stateOf(prospect.id);
  const [saved] = await db.insert(prospectReplies).values({
    prospectId: prospect.id, messageId: r.messageId ?? null, text: newWords(r.text) || (r.subject ?? "").trim(), reason: read.reason, detail: read.detail,
    stop: read.stop, decidedBy: read.by, followUpAt: read.followUpAt, play: before.play, receivedAt,
  }).onConflictDoNothing().returning();
  if (!saved) return null;
  await move(saved, before);
  // Someone who said stop earlier stays stopped, whatever they write now.
  const next = before.status === "do_not_contact" && !read.stop ? "They asked us to stop before. Read it yourself, and don't write unless they ask you to." : read.next;
  await db.update(prospects).set({ nextAction: next, updatedAt: new Date() }).where(eq(prospects.id, prospect.id));
  return saved;
}

export async function stateOf(id: string): Promise<State> {
  return foldOutcomes(await db.query.prospectOutcomes.findMany({ where: eq(prospectOutcomes.prospectId, id), orderBy: asc(prospectOutcomes.id) }));
}

async function move(r: Saved, before: State) {
  const reason = r.reason as Reason;
  // Not sure of the reason, so nothing is learned from it until a person has looked.
  if (r.decidedBy === "guess" && !r.stop) { if (before.status === "new" || before.status === "contacted") await recordOutcome(r.prospectId, "replied", null, SOURCE); return; }
  // The reason is kept even when they are stopped: it is what there is to learn from.
  if (isLost(reason)) await recordOutcome(r.prospectId, "lost", reason, SOURCE);
  // A machine isn't a reply, and a question after the demo doesn't undo the demo.
  else if (!r.stop && reason !== "out_of_office" && (before.status === "new" || before.status === "contacted")) await recordOutcome(r.prospectId, "replied", null, SOURCE);
  if (r.stop) await recordOutcome(r.prospectId, "do_not_contact", null, SOURCE);
}

/** A person read it and knows better. A stop is never taken back here: that stays final. `followUpAt`: the day they named, if the person gives one. */
export async function correctReply(id: number, reason: Reason, followUpAt?: Date): Promise<boolean> {
  if (!Object.hasOwn(REASONS, reason)) return false;
  const old = await db.query.prospectReplies.findFirst({ where: eq(prospectReplies.id, id) });
  if (!old) return false;
  const stop = old.stop || reason === "unsubscribe" || reason === "legal_threat" || reason === "hostile";
  const [saved] = await db.update(prospectReplies).set({ reason, stop, decidedBy: "person", followUpAt: stop ? null : (followUpAt ?? old.followUpAt) })
    .where(eq(prospectReplies.id, id)).returning();
  const before = await stateOf(saved.prospectId);
  await move(saved, before);
  if (before.status !== "do_not_contact" || stop) {
    await db.update(prospects).set({ nextAction: nextStep(reason, stop, saved.followUpAt, saved.detail), updatedAt: new Date() }).where(eq(prospects.id, saved.prospectId));
  }
  return true;
}

/** What a person wrote back. Returns whose reply it was, or null. */
export async function keepAnswer(id: number, answer: string): Promise<string | null> {
  const text = answer.trim().slice(0, 4000);
  if (!text) return null;
  const [saved] = await db.update(prospectReplies).set({ answer: text }).where(eq(prospectReplies.id, id)).returning();
  return saved?.prospectId ?? null;
}

/** Whose day to be written to again has come, oldest first. Never someone who has since said stop, said yes, or written something nobody has read yet. */
export async function dueAgain(now = new Date()): Promise<Saved[]> {
  const all = await db.query.prospectReplies.findMany({ orderBy: asc(prospectReplies.id) });
  const latest = new Map(all.map((r) => [r.prospectId, r]));
  const stopped = new Set(all.filter((r) => r.stop).map((r) => r.prospectId));
  const due = [...latest.values()].filter((r) => r.followUpAt && r.followUpAt <= now && r.decidedBy !== "guess" && !stopped.has(r.prospectId));
  const states = await Promise.all(due.map((r) => stateOf(r.prospectId)));
  return due.filter((_, i) => !["do_not_contact", "demo", "won"].includes(states[i].status)).sort((a, b) => a.followUpAt!.getTime() - b.followUpAt!.getTime());
}

/* ── the list ───────────────────────────────────────────────────────────── */

export type Heard = { prospectId: string; reason: Reason; trade: string; text: string; detail: string | null; answer: string | null; play: string | null; at: Date;
  /** A demo or a win came after this reply. */
  turned: boolean;
  /** Nobody has checked it. */
  guess: boolean;
};

export async function loadHeard(): Promise<Heard[]> {
  const [rows, log] = await Promise.all([
    db.select({ r: prospectReplies, trade: prospects.trade }).from(prospectReplies).innerJoin(prospects, eq(prospects.id, prospectReplies.prospectId)).orderBy(asc(prospectReplies.id)),
    db.query.prospectOutcomes.findMany({ orderBy: asc(prospectOutcomes.id) }),
  ]);
  return rows.map(({ r, trade }) => {
    const after = log.filter((e) => e.prospectId === r.prospectId && e.createdAt > r.createdAt);
    const then = foldOutcomes(after).reached;
    return {
      prospectId: r.prospectId, reason: r.reason as Reason, trade: readTrades(trade)[0] ? TRADES[readTrades(trade)[0]].label : trade?.trim() || "Trade not known", text: r.text,
      detail: r.detail, answer: r.answer, play: r.play, at: r.receivedAt, turned: then.has("demo") || then.has("won"), guess: r.decidedBy === "guess",
    };
  });
}

export type Objection = {
  reason: Reason; label: string;
  /** Businesses, not messages: one that says it twice counts once. */
  count: number;
  trades: { trade: string; count: number }[];
  turned: number;
  /** What was written back to the ones that turned, newest first. */
  answers: string[];
  /** Products named, most often first. */
  named: { name: string; count: number }[];
};

const tally = (names: string[]) => [...names.reduce((m, n) => m.set(n, (m.get(n) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

/** Every reason for a no, most common first. */
export function objections(heard: Heard[]): Objection[] {
  return (Object.keys(REASONS) as Reason[]).filter((r) => isLost(r) || r === "hostile").map((reason) => {
    const said = heard.filter((x) => x.reason === reason && !x.guess);
    const each = [...new Map(said.map((x) => [x.prospectId, x])).values()];
    const won = said.filter((x) => x.turned);
    return {
      reason, label: REASONS[reason], count: each.length,
      trades: tally(each.map((x) => x.trade)).map(([trade, count]) => ({ trade, count })),
      turned: new Set(won.map((x) => x.prospectId)).size,
      answers: [...new Set([...won].reverse().flatMap((x) => (x.answer ? [x.answer] : [])))],
      named: reason === "has_solution" ? tally(each.flatMap((x) => (x.detail ? [x.detail] : []))).map(([name, count]) => ({ name, count })) : [],
    };
  }).filter((o) => o.count > 0).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** What to try, per reason. Each says only what Leadgen does. A person rewrites and approves it. */
const TRY: Partial<Record<Reason, string>> = {
  distrusts_ai: "Open with the handover: it says it is an AI, and passes the caller to the team the moment they ask for a person. Offer a recording of a real handover.",
  has_solution: "Ask only about the calls their own set-up misses: evenings, weekends, two at once. If they say none, leave it.",
  price: "Put what one missed job costs them next to the price, using their own figure. Don't offer a discount.",
  not_now: "Ask for the month that suits and write then, once.",
  too_busy: "Offer to take calls off them, not to bring more work.",
  too_small: "Leave one-person businesses with few calls out of the next list.",
  not_decision_maker: "Find the owner's name before writing.",
  wrong_fit: "Check that they are open and take calls before writing.",
  hostile: "Read these yourself. If one approach causes them, stop using it.",
};
/** Under this many businesses, a pattern is a coincidence. */
export const FEW = 5;

export type Report = {
  from: Date; to: Date; replies: number; interested: number; guesses: number;
  rows: { trade: string; replies: number; top: { label: string; count: number; before: number }[] }[];
  /** Null until enough businesses gave the same reason. */
  tryNext: { reason: Reason; trade: string; count: number; of: number; idea: string } | null;
};

/** "Why we lost", for the seven days before `to`, against the seven before those. */
export function whyWeLost(heard: Heard[], to = new Date()): Report {
  const week = 7 * 86400_000, from = new Date(to.getTime() - week);
  const within = (a: number, b: number) => [...new Map(heard.filter((x) => x.reason !== "out_of_office" && x.at.getTime() > a && x.at.getTime() <= b).map((x) => [x.prospectId, x])).values()];
  const now = within(from.getTime(), to.getTime()), before = within(from.getTime() - week, from.getTime());
  const lost = (xs: Heard[]) => xs.filter((x) => !x.guess && (isLost(x.reason) || x.reason === "hostile" || x.reason === "unsubscribe"));
  const rows = tally(now.map((x) => x.trade)).map(([trade, replies]) => ({
    trade, replies,
    top: tally(lost(now).filter((x) => x.trade === trade).map((x) => x.reason)).slice(0, 3).map(([reason, count]) => ({
      label: REASONS[reason as Reason], count, before: lost(before).filter((x) => x.trade === trade && x.reason === reason).length,
    })),
  }));
  // Over everything heard, not one week of it, and only reasons something can be done about.
  const all = [...new Map(heard.map((x) => [`${x.prospectId} ${x.reason}`, x])).values()];
  const [best] = tally(all.filter((x) => TRY[x.reason] && !x.guess).map((x) => `${x.trade}\n${x.reason}`)).filter(([, n]) => n >= FEW);
  const [trade, reason] = best ? (best[0].split("\n") as [string, Reason]) : [];
  return {
    from, to, replies: now.length, interested: now.filter((x) => x.reason === "interested").length, guesses: now.filter((x) => x.guess).length, rows,
    tryNext: reason ? { reason, trade: trade!, count: best[1], of: new Set(all.filter((x) => x.trade === trade && x.reason !== "out_of_office").map((x) => x.prospectId)).size, idea: TRY[reason]! } : null,
  };
}
