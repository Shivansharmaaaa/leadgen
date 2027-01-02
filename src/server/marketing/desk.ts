import { desc } from "drizzle-orm";
import { db, messageVariants, prospectReplies } from "@/server/db";
import { briefFor, type Brief } from "./brief";
import { lift, load, tests, type Lift, type TestReport } from "./experiments";
import { dueAgain, loadHeard, objections, whyWeLost, type Objection, type Report } from "./objections";
import type { Reason } from "./replies";
import { loadProspects } from "./store";

/** Everything the outreach page shows. Nothing here sends. */

export type Mail = { id: number; prospectId: string; name: string; text: string; reason: Reason; stop: boolean; at: Date; followUpAt: Date | null; next: string | null };
export type Desk = {
  /** For choosing who a pasted reply is from: those written to come first. */
  businesses: { id: string; label: string }[];
  /** Unclear: nobody is written to again before a person has read it. */
  toRead: Mail[];
  /** Interested, and not answered yet. Oldest first. */
  toAnswer: Mail[];
  /** Agreed to a demo, and it isn't known yet how it went. */
  demos: Brief[];
  /** For the ones waiting for an answer, by business. */
  briefs: Map<string, Brief>;
  /** The day they named has come. */
  due: Mail[];
  noes: Objection[]; week: Report;
  wordings: (typeof messageVariants.$inferSelect)[];
  tests: TestReport[]; lift: Lift;
};

export async function loadDesk(now = new Date()): Promise<Desk> {
  const [{ all }, replies, due, heard, record] = await Promise.all([
    loadProspects(now), db.query.prospectReplies.findMany({ orderBy: desc(prospectReplies.id) }), dueAgain(now), loadHeard(), load(),
  ]);
  const byId = new Map(all.map((p) => [p.id, p]));
  const mail = (r: (typeof replies)[number]): Mail => ({
    id: r.id, prospectId: r.prospectId, name: byId.get(r.prospectId)?.name ?? "A business no longer listed", text: r.text, reason: r.reason as Reason, stop: r.stop,
    at: r.receivedAt, followUpAt: r.followUpAt, next: byId.get(r.prospectId)?.row.nextAction ?? null,
  });
  // Also true when the same phone or email said stop under another listing.
  const mayWrite = (r: (typeof replies)[number]) => byId.get(r.prospectId)?.blocked === false;
  const seen = new Set<string>();
  const latest = replies.filter((r) => !seen.has(r.prospectId) && seen.add(r.prospectId));
  const waiting = latest.filter((r) => r.reason === "interested" && r.decidedBy !== "guess" && !r.answer && mayWrite(r)).reverse();
  return {
    businesses: [...all].sort((a, b) => Number(a.state.status === "new") - Number(b.state.status === "new") || a.name.localeCompare(b.name))
      .map((p) => ({ id: p.id, label: [p.name, p.row.city].filter(Boolean).join(", ") })),
    toRead: replies.filter((r) => r.decidedBy === "guess").map(mail),
    toAnswer: waiting.map(mail),
    demos: all.filter((p) => p.state.status === "demo" && !p.blocked).sort((a, b) => a.state.lastAt!.getTime() - b.state.lastAt!.getTime()).map((p) => briefFor(p, heard)),
    briefs: new Map(waiting.map((r) => [r.prospectId, briefFor(byId.get(r.prospectId)!, heard)])),
    due: due.filter(mayWrite).map(mail),
    noes: objections(heard), week: whyWeLost(heard, now),
    wordings: record.variants, tests: tests(record, now), lift: lift(record, now),
  };
}
