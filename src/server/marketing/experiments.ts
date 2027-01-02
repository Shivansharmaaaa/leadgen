import { asc, eq } from "drizzle-orm";
import { db, messageVariants, prospectCohorts, prospectOutcomes } from "@/server/db";
import { PROMISE_PATTERNS } from "@/server/core/guardrails";
import type { OutcomeEvent } from "./learn";
import { PLAYS, type Play } from "./plays";
import { REASONS, type Ask, type Reason } from "./replies";
import { TRADES } from "./signals";
import { loadProspects } from "./store";

/**
 * Which wording works, and whether writing to people works at all.
 *
 * Versions of one part of an email compete by Thompson sampling, by trade. One
 * business in ten is left alone, so there is something to compare with. What
 * counts is a demo or a win, never an open or a reply. Nothing here sends, and
 * no version is used before a person has approved it.
 */

type Variant = typeof messageVariants.$inferSelect;
type Cohort = typeof prospectCohorts.$inferSelect;

export const HOLDOUT = 0.1;
/**
 * How long each business gets to say yes. The same for everybody, and nobody
 * is counted before it is over: a yes comes sooner than silence does, so
 * counting early would flatter whatever was tried last.
 */
export const WINDOW_DAYS = 28;
/** Under this many finished businesses a side, no winner is named. */
export const ENOUGH_EACH = 30;
const WINDOW = WINDOW_DAYS * 86400_000;

/* ── the wording ────────────────────────────────────────────────────────── */

export const PARTS = { subject: "Subject line", opening: "First line", offer: "What we offer", ask: "What we ask for" } as const;
export type Part = keyof typeof PARTS;
const LONGEST: Record<Part, number> = { subject: 70, opening: 400, offer: 400, ask: 160 };

const findPlay = (id: string): Play | undefined => PLAYS.find((p) => p.id === id);
const tagOf = (p: Play) => `${p.id}@${p.version}`;

/** The draft with one part swapped. Null when it has no such part. The name, address and opt-out lines can't be reached from here. */
export function withPart(draft: string, part: Part, text: string, business = ""): string | null {
  const blocks = draft.split("\n\n");
  const foot = blocks.findIndex((b) => b.startsWith("[YOUR NAME]"));
  if (!blocks[0].startsWith("Subject: ") || foot < 4) return null;
  const at = { subject: 0, opening: 2, offer: foot - 2, ask: foot - 1 }[part];
  if (part === "offer" && at <= 2) return null;
  // A function, so a "$&" in a name is text.
  const words = text.replace(/\{business\}/g, () => business.replace(/\s+/g, " ").trim().slice(0, 80));
  blocks[at] = part === "subject" ? `Subject: ${words}` : words;
  return blocks.join("\n\n");
}

const NEVER: [RegExp, string][] = [
  [/[$£€]\s?\d|\b\d[\d,.]*\s?(?:dollars|pounds|quid|usd|cad|gbp|bucks)\b/i, "It states a price."],
  [/\d\s?(?:%|percent\b|per cent\b|x\b|times\b)/i, "It states a figure nobody has measured."],
  [/\b(?:guarantee\w*|risk[- ]free|no risk|never miss(?:es)?|always answers|every (?:single )?call)\b/i, "It promises something."],
  [/\b(?:hurry|urgent|act now|last chance|limited (?:time|offer|spots?)|only \w+ (?:spots?|places?|left)|(?:offer )?(?:ends|expires)|today only|before it'?s too late|running out)\b/i, "It makes up a rush."],
  [/^\s*(?:re|fwd?)\s*:/i, "It looks like an answer to an email they never wrote."],
  [/\b(?:(?:as|following|per) (?:we|our|you|my)\b[^.]{0,20}\b(?:discussed|asked|requested|conversation|call|chat|agreed)|you (?:asked|requested|signed up)|as promised)\b/i, "It says they asked for this."],
  [/\b(?:i(?:'m| am| was)|as) (?:a|one of your|your) (?:\w+ )?(?:customer|client|patient|regular|neighbou?r)\b/i, "It pretends to be a customer."],
  [/\b(?:our|other|happy|hundreds of|thousands of|many) (?:\w+ )?(?:customers|clients|users)\b|\btrusted by\b|\b(?:hundreds|thousands|dozens) of (?:\w+ )?(?:businesses|companies|owners)\b|\baward|\bleading\b|\bnumber one\b|#1/i, "It claims customers or a standing we don't have."],
  [/https?:|www\.|\b[\w-]+\.(?:com|net|io|ai|app|co)\b/i, "It has a link in it."],
  [/\b(?:real|actual) (?:person|human|receptionist)\b[^.]{0,20}\b(?:answers?|picks? up)\b|\bnobody (?:can|will) (?:tell|know)\b|\bsounds? (?:just|exactly) like a (?:person|human)\b/i, "It hides that this is an AI."],
];

/** Why a person can't approve this wording. Empty = nothing found; whether it is true and fair is theirs to judge. */
export function problems(play: string, part: Part, text: string): string[] {
  const p = findPlay(play), t = text.trim();
  if (!p) return ["There is no such approach."];
  if (!t) return ["It is empty."];
  const before = p.draft({ business: "Example" }), after = withPart(before, part, t, "Example");
  if (p.channel !== "email" || after === null) return ["This approach has no such part to change."];
  const found = NEVER.filter(([re]) => re.test(t)).map(([, why]) => why);
  if (!found.includes("It promises something.") && PROMISE_PATTERNS.some((re) => re.test(t))) found.push("It promises something.");
  if (t.length > LONGEST[part]) found.push(`It is longer than ${LONGEST[part]} characters.`);
  if (part === "subject" ? /\n/.test(t) : /\n\s*\n/.test(t)) found.push("It must be one paragraph.");
  if (/[[\]<>]|\{(?!business\})/.test(t)) found.push("It has a blank in it nobody will fill. Only {business} is filled in.");
  if (/[A-Z]{5,}/.test(t) || /!\s*!|[\u{1F300}-\u{1FAFF}]/u.test(t)) found.push("It shouts.");
  if (/\bAI\b/.test(before) && !/\bAI\b/.test(after)) found.push("The email no longer says it is about an AI.");
  if (after === before) found.push("It is the same as the original.");
  return found;
}

/** Keeps a wording for a person to approve. */
export async function addVariant(v: { play: string; part: Part; text: string; answers?: Reason; trade?: string; by?: "model" | "person" }): Promise<{ id: number } | { problems: string[] }> {
  const text = v.text.trim();
  const wrong = problems(v.play, v.part, text);
  if (wrong.length) return { problems: wrong };
  const [saved] = await db.insert(messageVariants).values({ play: v.play, part: v.part, text, answers: v.answers ?? null, trade: v.trade ?? null, by: v.by ?? "person" }).onConflictDoNothing().returning();
  return saved ? { id: saved.id } : { problems: ["That wording is already in the list."] };
}

/** What a writer may say. Kept to what is built. */
const FACTS = `Leadgen is an AI front desk for local businesses. It is new and has no customers to name.
It answers calls, asks what the caller needs, and books it or passes the caller to the team. It also answers texts and web chat.
It says it is an AI. When a caller asks for a person, it passes them to the team.`;

/**
 * A new wording that answers the objection heard most, for a person to
 * approve. `write` is passed in, so nothing in marketing/ imports a model.
 */
export async function propose(v: { play: string; part: Part; reason: Reason; trade: string; idea: string }, write: Ask): Promise<{ id: number; text: string } | { problems: string[] }> {
  const p = findPlay(v.play);
  if (!p) return { problems: ["There is no such approach."] };
  const asked = `Rewrite one part of a sales email to a local business: the ${PARTS[v.part].toLowerCase()}.
The reason most often given for saying no (${v.trade}): ${REASONS[v.reason]}.
What to try: ${v.idea}

The only facts you may use:
${FACTS}

Plain, short words, under ${LONGEST[v.part]} characters, one paragraph. No price, figure, promise, rush, link, or claim about other customers. Don't say they wrote to us. Write {business} where the name goes.
Answer with the new wording only.`;
  const text = (await write(asked, p.draft({ business: "{business}" }))).trim().replace(/^["“]?\s*(?:subject\s*:)?\s*["“]?\s*/i, "").replace(/["”]$/, "").trim();
  const saved = await addVariant({ play: v.play, part: v.part, text, answers: v.reason, trade: v.trade, by: "model" });
  return "id" in saved ? { ...saved, text } : saved;
}

/** A person says yes. One part of an approach is tested at a time, or nobody could tell which change did it. */
export async function approve(id: number): Promise<string[]> {
  return db.transaction(async (tx) => {
    // Locked, so two approvals can't start two tests at once.
    const all = await tx.select().from(messageVariants).orderBy(asc(messageVariants.id)).for("update");
    const v = all.find((x) => x.id === id);
    if (!v || v.status !== "draft") return ["There is no such draft."];
    const wrong = problems(v.play, v.part as Part, v.text);
    const other = all.find((x) => x.play === v.play && x.status === "live" && x.part !== v.part);
    if (other) wrong.push(`${PARTS[other.part as Part]} is being tested for this approach. Finish that first.`);
    if (!wrong.length) await tx.update(messageVariants).set({ status: "live", approvedAt: new Date() }).where(eq(messageVariants.id, id));
    return wrong;
  });
}

/** Turned down, or taken out of the test. What it taught is kept. */
export async function retire(id: number): Promise<boolean> {
  return (await db.update(messageVariants).set({ status: "retired" }).where(eq(messageVariants.id, id)).returning()).length > 0;
}

/* ── chance ─────────────────────────────────────────────────────────────── */

const normal = (rand: () => number) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
/** Marsaglia and Tsang. */
function gamma(a: number, rand: () => number): number {
  if (a < 1) return gamma(a + 1, rand) * (1 - rand()) ** (1 / a);
  const d = a - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal(rand), v = (1 + c * x) ** 3;
    if (v > 0 && Math.log(1 - rand()) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}
const beta = (a: number, b: number, rand: () => number) => { const x = gamma(a, rand), y = gamma(b, rand); return x + y > 0 ? x / (x + y) : 0.5; };

export type Tally = { n: number; yes: number };
/** About 1 in 20 agreeing to a demo, held loosely: the same guess learn.ts starts from. */
const START = { yes: 1, no: 19 };
/** What a wording did in other trades counts as at most this many businesses in this one. */
const BORROWED = 20;

/** One plausible rate for a wording in a trade, leaning on its record elsewhere while the trade has little of its own. */
function drawRate(here: Tally, elsewhere: Tally, rand: () => number): number {
  const overall = Math.min(0.999, Math.max(0.001, beta(START.yes + elsewhere.yes, START.no + elsewhere.n - elsewhere.yes, rand)));
  return beta(overall * BORROWED + here.yes, (1 - overall) * BORROWED + here.n - here.yes, rand);
}

/** Thompson sampling: each wording draws a plausible rate, and the highest is used. Returns its place in the list. */
export function pickArm(arms: { here: Tally; elsewhere: Tally }[], rand: () => number): number {
  const drawn = arms.map((a) => drawRate(a.here, a.elsewhere, rand));
  return drawn.indexOf(Math.max(...drawn));
}

/** Newcombe's 95% range for a difference. The plain one shrinks to nothing when a group has no yes at all, which here is the usual case. */
export function difference(a: Tally, b: Tally): { by: number; low: number; high: number } {
  const wilson = ({ n, yes }: Tally) => {
    const z = 1.96, p = yes / n, mid = (p + z * z / (2 * n)) / (1 + z * z / n);
    const half = (z / (1 + z * z / n)) * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return { p, low: mid - half, high: mid + half };
  };
  const x = wilson(a), y = wilson(b), by = x.p - y.p;
  return { by, low: by - Math.hypot(x.p - x.low, y.high - y.p), high: by + Math.hypot(x.high - x.p, y.p - y.low) };
}

/* ── who gets what ──────────────────────────────────────────────────────── */

/** When they first agreed to a demo or became a customer. What was undone doesn't count. */
function yesAt(log: OutcomeEvent[]): number | null {
  const live: OutcomeEvent[] = [];
  for (const e of log) if (e.kind !== "undo") live.push(e); else if (live.at(-1)?.kind !== "do_not_contact") live.pop();
  return live.find((e) => e.kind === "demo" || e.kind === "won")?.createdAt.getTime() ?? null;
}

/** Null until their time is up. */
function outcome(log: OutcomeEvent[], from: Date, now: Date): boolean | null {
  const end = from.getTime() + WINDOW, yes = yesAt(log);
  if (now.getTime() < end) return null;
  return yes !== null && yes >= from.getTime() && yes <= end;
}

/** Everything on record, for tests() and lift(). */
export async function load() {
  const [cohorts, variants, log] = await Promise.all([
    db.query.prospectCohorts.findMany({ orderBy: asc(prospectCohorts.assignedAt) }),
    db.query.messageVariants.findMany({ orderBy: asc(messageVariants.id) }),
    db.query.prospectOutcomes.findMany({ orderBy: asc(prospectOutcomes.id) }),
  ]);
  const logs = new Map<string, typeof log>();
  for (const e of log) { const l = logs.get(e.prospectId); if (l) l.push(e); else logs.set(e.prospectId, [e]); }
  return { cohorts, variants, logs };
}
export type Loaded = Awaited<ReturnType<typeof load>>;

/** The day they were written to with the approach they were given. Null if they weren't: then the wording wasn't tried. */
function writtenAt(c: Cohort, d: Loaded): Date | null {
  return (d.logs.get(c.prospectId) ?? []).find((e) => e.kind === "contacted" && e.play === c.play && e.createdAt >= c.assignedAt)?.createdAt ?? null;
}

/** A wording's record, over those whose time is up. `id` null is the original. */
function record(d: Loaded, tag: string, part: string, id: number | null, now: Date, keep: (c: Cohort) => boolean = () => true): Tally {
  const t = { n: 0, yes: 0 };
  for (const c of d.cohorts) {
    if (c.cohort !== "outreach" || c.play !== tag || c.part !== part || c.variantId !== id || !keep(c)) continue;
    const from = writtenAt(c, d), said = from && outcome(d.logs.get(c.prospectId) ?? [], from, now);
    if (said === null) continue;
    t.n++; if (said) t.yes++;
  }
  return t;
}

const liveFor = (d: Loaded, play: string) => d.variants.filter((v) => v.play === play && v.status === "live");

export type Given = { prospectId: string; cohort: "outreach" | "holdout"; variantId: number | null;
  /** To edit, approve and send by hand. Null for the ones left alone. */
  draft: string | null;
};

/**
 * Puts businesses in the test, once and for good: left alone, or given a
 * wording. Only ones nobody has written to, who haven't said stop, and with
 * the lawful reason for writing on record.
 */
export async function enrol(ids: string[], playId: string, o: { rand?: () => number; now?: Date } = {}): Promise<{ given: Given[]; skipped: { id: string; why: string }[] }> {
  const play = findPlay(playId), rand = o.rand ?? Math.random, now = o.now ?? new Date();
  const given: Given[] = [], skipped: { id: string; why: string }[] = [];
  if (!play) return { given, skipped: ids.map((id) => ({ id, why: "There is no such approach." })) };
  const [d, { all }] = await Promise.all([load(), loadProspects(now)]);
  const tag = tagOf(play), live = liveFor(d, play.id), part = live[0]?.part ?? null;
  const byId = new Map(all.map((p) => [p.id, p]));
  const inTest = new Set(d.cohorts.map((c) => c.prospectId));
  // The same owner under two entries must not be both written to and left alone.
  const known = new Set(all.filter((p) => inTest.has(p.id)).flatMap((p) => [p.row.phone, p.row.publicEmail]).filter(Boolean));

  for (const id of new Set(ids)) {
    const p = byId.get(id);
    const why = !p ? "It isn't in the list."
      : inTest.has(id) ? "It is already in the test."
      : p.blocked ? "They asked us to stop."
      : p.state.status !== "new" ? "They have been written to before."
      : !p.row.lawfulBasis?.trim() ? "No lawful reason for writing is on record."
      : !(play.fits.countries as string[]).includes(p.row.country) ? "This approach isn't for their country."
      : known.has(p.row.phone) || known.has(p.row.publicEmail) ? "The same phone or email is already in the test."
      : null;
    if (!p || why) { skipped.push({ id, why: why! }); continue; }

    const segment = p.trades[0] ?? "other";
    const cohort = rand() < HOLDOUT ? "holdout" : "outreach";
    const arms: (Variant | null)[] = [null, ...live];
    const arm = cohort === "holdout" || !part ? null : arms[pickArm(arms.map((v) => ({
      here: record(d, tag, part, v?.id ?? null, now, (c) => c.segment === segment),
      elsewhere: record(d, tag, part, v?.id ?? null, now, (c) => c.segment !== segment),
    })), rand)];
    const [saved] = await db.insert(prospectCohorts).values({
      prospectId: id, cohort, segment, assignedAt: now, ...(cohort === "outreach" ? { play: tag, part, variantId: arm?.id ?? null } : {}),
    }).onConflictDoNothing().returning();
    if (!saved) { skipped.push({ id, why: "It is already in the test." }); continue; }
    for (const k of [p.row.phone, p.row.publicEmail]) if (k) known.add(k);
    const draft = play.draft({ business: p.name, city: p.row.city ?? undefined });
    given.push({ prospectId: id, cohort, variantId: saved.variantId, draft: cohort === "holdout" ? null : arm ? withPart(draft, arm.part as Part, arm.text, p.name) : draft });
  }
  return { given, skipped };
}

/** Anything that shows or sends outreach must leave these out. */
export async function leftAlone(): Promise<Set<string>> {
  const rows = await db.query.prospectCohorts.findMany({ where: eq(prospectCohorts.cohort, "holdout") });
  return new Set(rows.map((r) => r.prospectId));
}

/* ── what it shows ──────────────────────────────────────────────────────── */

export type ArmReport = Tally & { id: number | null; text: string; live: boolean; waiting: number; trades: (Tally & { trade: string })[] };
export type TestReport = { play: string; part: Part; arms: ArmReport[]; best: number | null | undefined; says: string };

const tradeName = (key: string) => (key in TRADES ? TRADES[key as keyof typeof TRADES].label : "Other");

/** Every test of wording. `best` is undefined until one is clearly ahead. */
export function tests(d: Loaded, now = new Date()): TestReport[] {
  const tried = new Map(d.variants.filter((v) => v.status !== "draft" && v.approvedAt).map((v) => [`${v.play}\n${v.part}`, v]));
  return [...tried.values()].flatMap(({ play: id, part }) => {
    const play = findPlay(id);
    if (!play) return [];
    const tag = tagOf(play);
    const mine = d.cohorts.filter((c) => c.play === tag && c.part === part);
    const arms = [null, ...d.variants.filter((v) => v.play === id && v.part === part && v.approvedAt)].map((v): ArmReport => {
      const own = mine.filter((c) => c.variantId === (v?.id ?? null)), t = record(d, tag, part, v?.id ?? null, now);
      return {
        ...t, id: v?.id ?? null, text: v?.text ?? "The original", live: !v || v.status === "live", waiting: own.length - t.n,
        trades: [...new Set(own.map((c) => c.segment))].map((s) => ({ trade: tradeName(s), ...record(d, tag, part, v?.id ?? null, now, (c) => c.segment === s) })).filter((x) => x.n),
      };
    });
    const running = arms.filter((a) => a.live), top = [...running].sort((a, b) => b.yes / (b.n || 1) - a.yes / (a.n || 1))[0];
    const short = running.filter((a) => a.n < ENOUGH_EACH);
    // Ahead of each of the others by more than chance explains. Stricter with more of them, or trying many would find a "winner" by luck.
    const ahead = running.length > 1 && !short.length && running.every((a) => a === top || clearlyAhead(top, a, running.length - 1));
    return [{
      play: id, part: part as Part, arms, best: ahead ? top.id : undefined,
      says: running.length < 2 ? "Nothing is being tested now."
        : short.length ? `Too early to say. Each wording needs ${ENOUGH_EACH} businesses whose ${WINDOW_DAYS} days are over; the fewest so far is ${Math.min(...running.map((a) => a.n))}.`
        : ahead ? `"${top.text}" is ahead: ${top.yes} of ${top.n} agreed to a demo.` : "No clear winner yet.",
    }];
  });
}

/** Chance that `a` is truly better, from the counts alone: 95%, shared out over the comparisons made. */
function clearlyAhead(a: Tally, b: Tally, comparisons: number): boolean {
  const rand = fixed(), draws = 20_000;
  let better = 0;
  for (let i = 0; i < draws; i++) if (beta(START.yes + a.yes, START.no + a.n - a.yes, rand) > beta(START.yes + b.yes, START.no + b.n - b.yes, rand)) better++;
  return better / draws >= 1 - 0.05 / comparisons;
}
/** The same report twice says the same thing. */
function fixed(): () => number {
  let s = 20270102;
  return () => { s = (Math.imul(s, 48271) >>> 0) % 2147483647 || 1; return s / 2147483647; };
}

export type Lift = { outreach: Tally; holdout: Tally; by: number | null; low: number | null; high: number | null; proven: boolean;
  /** In the test, but their time isn't up. */
  waiting: number;
  /** Given a wording and never written to. They still count, or the two groups would no longer be alike. */
  notWritten: number;
  /** Left-alone businesses somebody wrote to anyway. */
  broken: number;
  says: string;
};

/** Does writing to businesses bring demos that wouldn't have come anyway? */
export function lift(d: Loaded, now = new Date()): Lift {
  const t = { outreach: { n: 0, yes: 0 }, holdout: { n: 0, yes: 0 } };
  let waiting = 0, notWritten = 0, broken = 0;
  for (const c of d.cohorts) {
    const log = d.logs.get(c.prospectId) ?? [], said = outcome(log, c.assignedAt, now), written = log.some((e) => e.kind === "contacted" && e.createdAt >= c.assignedAt);
    if (c.cohort === "holdout" && written) broken++;
    if (said === null) { waiting++; continue; }
    const g = t[c.cohort as "outreach" | "holdout"];
    g.n++; if (said) g.yes++;
    if (c.cohort === "outreach" && !written) notWritten++;
  }
  const r = t.outreach.n && t.holdout.n ? difference(t.outreach, t.holdout) : null;
  const early = Math.min(t.outreach.n, t.holdout.n) < ENOUGH_EACH;
  const proven = !early && r !== null && r.low > 0;
  const counts = `${t.outreach.yes} of ${t.outreach.n} we set out to write to agreed to a demo, against ${t.holdout.yes} of ${t.holdout.n} left alone.`;
  return {
    ...t, by: r?.by ?? null, low: r?.low ?? null, high: r?.high ?? null, proven, waiting, notWritten, broken,
    says: early ? `Too early to say: ${counts} Each group needs ${ENOUGH_EACH}.` : proven ? `Outreach brings demos: ${counts}` : r!.high < 0 ? `Outreach may be costing demos: ${counts}` : `Not proven: ${counts} That difference could be chance.`,
  };
}
