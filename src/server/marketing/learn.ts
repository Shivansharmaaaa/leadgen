import type { Play } from "./plays";
import { SIGNAL_KEYS, SIGNAL_KIND_KEYS, SIGNAL_KINDS, SIGNALS, TRADE_KEYS, TRADES, type SignalKey, type SignalKind, type Signals, type TradeKey } from "./signals";

/**
 * Learning which businesses become customers.
 *
 * Bayesian logistic regression over a dozen signals, predicting a demo or a
 * win. `learning/train.ts` can't do this job: it is tied to lead features,
 * needs 20 labels before it says anything, and gives no uncertainty, which is
 * what the sampling below explores with. Here the researcher's fit and pain
 * scores are the prior, so the ranking is usable with no outcomes at all and
 * moves only as far as the evidence pushes it.
 */
export type Candidate = { id: string; name: string; fit: number | null; pain: number | null; trades: TradeKey[]; signals: Signals;
  /** How strong each "why now" signal is, 0-1, on the day that matters: today, or the day they were contacted. */
  fresh?: Partial<Record<SignalKind, number>>;
};
export type Example = Candidate & { label: 0 | 1; won: boolean; play?: string | null };

/** Silence counts as a no only after this long. */
export const WAIT_DAYS = 21;
/** Below this, the page says "still learning" and shows no percentages. */
export const ENOUGH = { results: 30, each: 5 };

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/* ── outcomes ───────────────────────────────────────────────────────────── */

export const OUTCOMES = ["contacted", "replied", "demo", "won", "lost", "do_not_contact"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const LOST_REASONS = {
  not_now: "Not now", price: "Price", has_solution: "Has a solution", distrusts_ai: "Doesn't want AI",
  too_small: "Too small", too_busy: "Too busy", not_decision_maker: "Wrong person", wrong_fit: "Wrong fit", other: "Other",
} as const;
export type LostReason = keyof typeof LOST_REASONS;

export type OutcomeEvent = { kind: string; reason: string | null; play?: string | null; createdAt: Date };
export type State = { status: Outcome | "new"; reason: string | null; reached: Set<string>; firstAt: Date | null; lastAt: Date | null; play: string | null };

/** Where a prospect stands, from its log in order. "undo" takes back the event before it, except do_not_contact. */
export function foldOutcomes(log: OutcomeEvent[]): State {
  const live: OutcomeEvent[] = [];
  for (const e of log) {
    if (e.kind !== "undo") live.push(e);
    else if (live.at(-1)?.kind !== "do_not_contact") live.pop();
  }
  const last = live.at(-1);
  const stopped = log.some((e) => e.kind === "do_not_contact");
  return {
    status: stopped ? "do_not_contact" : ((last?.kind as Outcome | undefined) ?? "new"),
    reason: last?.reason ?? null, reached: new Set(live.map((e) => e.kind)), firstAt: live[0]?.createdAt ?? null, lastAt: last?.createdAt ?? null,
    play: live.filter((e) => e.play).at(-1)?.play ?? null,
  };
}

/** 1 = demo or win, 0 = no, null = nothing to learn yet. */
export function labelOf(s: State, now = new Date()): 0 | 1 | null {
  if (s.status === "do_not_contact" || s.status === "new") return null;
  if (s.reached.has("demo") || s.reached.has("won")) return 1;
  // "Not now" is about timing. It says nothing about whether the business fits.
  if (s.status === "lost") return s.reason === "not_now" ? null : 0;
  return now.getTime() - s.lastAt!.getTime() >= WAIT_DAYS * 86400_000 ? 0 : null;
}

/* ── the model ──────────────────────────────────────────────────────────── */

/** "No online booking" is already a signal above, so it isn't counted twice. */
const FRESH = SIGNAL_KIND_KEYS.filter((k) => k !== "no_online_booking");

/** Mean and spread of each weight before any outcome. Only the scores start with an opinion. */
type Weight = { key: string; mean: number; sd: number };
const PRIOR: Weight[] = [
  // About 1 in 20 contacted businesses agreeing to a demo: a guess, held loosely.
  { key: "bias", mean: Math.log(0.05 / 0.95), sd: 1 },
  { key: "score", mean: 0.8, sd: 0.5 },
  ...TRADE_KEYS.map((key) => ({ key, mean: 0, sd: 0.7 })),
  // The skill ranks a business that already has an AI receptionist last.
  ...SIGNAL_KEYS.map((key) => ({ key, mean: key === "ai_receptionist" ? -4 : 0, sd: 0.7 })),
  // A signal from today is worth about one point of research score, until results say otherwise.
  ...FRESH.map((key) => ({ key, mean: 0.35, sd: 0.5 })),
];

/** Yes is +1, no is -1, unknown is 0: unknown moves the score neither way. */
function encode(c: Candidate): number[] {
  const sign = (v: boolean | undefined) => (v === undefined ? 0 : v ? 1 : -1);
  return [
    1, c.fit === null || c.pain === null ? 0 : (c.fit + c.pain - 5) / 2.5,
    ...TRADE_KEYS.map((k) => (c.trades.length ? sign(c.trades.includes(k)) : 0)),
    ...SIGNAL_KEYS.map((k) => sign(c.signals[k])),
    // Absent is 0, which moves nothing: nobody seeing an advert isn't proof there is none.
    ...FRESH.map((k) => c.fresh?.[k] ?? 0),
  ];
}

export type Model = {
  /** Posterior mean, and the Cholesky factor of its precision. */
  mean: number[]; chol: number[][];
  results: number; positives: number; ready: boolean; won: Candidate[];
};

const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);

function cholesky(a: number[][]): number[][] {
  const l = a.map((r) => r.map(() => 0));
  for (let i = 0; i < a.length; i++) for (let j = 0; j <= i; j++) {
    let s = a[i][j];
    for (let k = 0; k < j; k++) s -= l[i][k] * l[j][k];
    l[i][j] = i === j ? Math.sqrt(s) : s / l[j][j];
  }
  return l;
}
/** Solve L x = b. */
function forward(l: number[][], b: number[]): number[] {
  const x: number[] = [];
  for (let i = 0; i < b.length; i++) x.push((b[i] - x.reduce((s, v, k) => s + l[i][k] * v, 0)) / l[i][i]);
  return x;
}
/** Solve Lᵀ x = b. */
function backward(l: number[][], b: number[]): number[] {
  const x = b.map(() => 0);
  for (let i = b.length - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < b.length; k++) s -= l[k][i] * x[k];
    x[i] = s / l[i][i];
  }
  return x;
}

type Posterior = Pick<Model, "mean" | "chol">;

/** Newton's method to the posterior mode, then a Gaussian around it (Laplace). `offset` is log-odds already explained. */
function fit(prior: Weight[], X: number[][], y: number[], offset = y.map(() => 0)): Posterior {
  const mean = prior.map((p) => p.mean);
  let chol: number[][] = [];
  for (let step = 0; step < 30; step++) {
    const grad = prior.map((p, i) => (p.mean - mean[i]) / p.sd ** 2);
    const precision = prior.map((p, i) => prior.map((_, j) => (i === j ? 1 / p.sd ** 2 : 0)));
    X.forEach((x, n) => {
      const p = sigmoid(offset[n] + dot(mean, x));
      for (let i = 0; i < x.length; i++) {
        grad[i] += (y[n] - p) * x[i];
        for (let j = 0; j < x.length; j++) precision[i][j] += p * (1 - p) * x[i] * x[j];
      }
    });
    chol = cholesky(precision);
    const move = backward(chol, forward(chol, grad));
    move.forEach((m, i) => { mean[i] += Math.max(-1, Math.min(1, m)); });
    if (Math.max(...move.map(Math.abs)) < 1e-6) break;
  }
  return { mean, chol };
}

const enough = (results: number, positives: number) => results >= ENOUGH.results && Math.min(positives, results - positives) >= ENOUGH.each;

export function learn(examples: Example[]): Model {
  const positives = examples.filter((e) => e.label === 1).length;
  return {
    ...fit(PRIOR, examples.map(encode), examples.map((e) => e.label)),
    results: examples.length, positives, ready: enough(examples.length, positives),
    won: examples.filter((e) => e.won),
  };
}

/** Chance of a demo or win, with a 90% range. Show it only when model.ready. */
export function predict(model: Model, c: Candidate): { p: number; low: number; high: number } {
  const x = encode(c), z = dot(model.mean, x);
  const spread = 1.645 * Math.sqrt(forward(model.chol, x).reduce((s, v) => s + v * v, 0));
  return { p: sigmoid(z), low: sigmoid(z - spread), high: sigmoid(z + spread) };
}

/**
 * 0-1: how much a business resembles the ones already won, over what is known
 * about both. Null until there is a win and at least two things to compare.
 */
export function lookalike(c: Candidate, won: Candidate[]): number | null {
  const each = won.filter((w) => w.id !== c.id).flatMap((w) => {
    const same: boolean[] = SIGNAL_KEYS.filter((k) => c.signals[k] !== undefined && w.signals[k] !== undefined)
      .map((k) => c.signals[k] === w.signals[k]);
    if (c.trades.length && w.trades.length) same.push(c.trades.some((t) => w.trades.includes(t)));
    return same.length < 2 ? [] : [same.filter(Boolean).length / same.length];
  }).sort((a, b) => b - a).slice(0, 3);
  return each.length ? each.reduce((a, b) => a + b, 0) / each.length : null;
}

/** A nudge on top of the model, growing with the number of wins. At most half a point of log-odds. */
const lookalikeBonus = (c: Candidate, won: Candidate[]) =>
  ((lookalike(c, won) ?? 0.5) - 0.5) * (won.length / (won.length + 5));

/* ── choosing ───────────────────────────────────────────────────────────── */

/** Small seeded generator (mulberry32), so a page reload shows the same batch. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gaussian = (rand: () => number) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

/** One plausible set of weights. */
function draw(m: Posterior, rand: () => number): number[] {
  const noise = backward(m.chol, m.mean.map(() => gaussian(rand)));
  return m.mean.map((v, i) => v + noise[i]);
}

export type BatchPick<T extends Candidate> = { candidate: T; exploring: boolean; lookalike: number | null; reasons: string[]; unknown: string[] };

/**
 * The next batch, by Thompson sampling: each place draws one plausible version
 * of the model and takes its favourite. Where the model is sure the draws
 * agree; where it isn't they differ, and that is the exploring. With no
 * results there is nothing to weigh the scores against, so it follows them.
 */
export function pickBatch<T extends Candidate>(candidates: T[], model: Model, size: number, rand: () => number): BatchPick<T>[] {
  const pool = candidates.map((c) => ({ c, x: encode(c), bonus: lookalikeBonus(c, model.won) }));
  const rank = (w: number[]) => [...pool].sort((a, b) => dot(w, b.x) + b.bonus - dot(w, a.x) - a.bonus || a.c.name.localeCompare(b.c.name));
  const safest = rank(model.mean).slice(0, size);
  let chosen = safest;
  if (model.results) {
    chosen = [];
    while (chosen.length < size && chosen.length < pool.length) {
      const best = rank(draw(model, rand)).find((r) => !chosen.includes(r))!;
      chosen.push(best);
    }
  }
  return chosen.map((r) => {
    return {
      candidate: r.c, exploring: !safest.includes(r), lookalike: lookalike(r.c, model.won), reasons: reasons(r.c, model),
      unknown: SIGNAL_KEYS.filter((k) => k !== "ai_receptionist" && r.c.signals[k] === undefined).map((k) => SIGNALS[k].yes.replace(/^Already has |^Offers /, "").toLowerCase()),
    };
  });
}

/** The signals that moved this business most, in words. */
function reasons(c: Candidate, model: Model): string[] {
  const x = encode(c);
  const moved = PRIOR.map((p, i) => ({ key: p.key, by: model.mean[i] * x[i] })).slice(2)
    .filter((m) => Math.abs(m.by) >= 0.1 && !(m.key in TRADES && !c.trades.includes(m.key as TradeKey)))
    .sort((a, b) => Math.abs(b.by) - Math.abs(a.by)).slice(0, 3)
    .map((m) => `${describe(m.key, m.key in SIGNALS ? c.signals[m.key as SignalKey]! : true)}: ${m.by > 0 ? "raises" : "lowers"} its chances, ${model.results ? "from results so far" : "a starting guess"}`);
  const scores = c.fit === null || c.pain === null ? "Not scored yet" : `Research scores: fit ${c.fit}/5, signs they need it ${c.pain}/5`;
  return [scores, ...moved];
}

const describe = (key: string, value: boolean) =>
  key in TRADES ? TRADES[key as TradeKey].label : key in SIGNAL_KINDS ? SIGNAL_KINDS[key as SignalKind].label : SIGNALS[key as SignalKey][value ? "yes" : "no"];

/* ── what it has learned ────────────────────────────────────────────────── */

export type Learned = { label: string; results: number; positives: number; effect: "helps" | "hurts" | "unclear" };

/** Raw counts per signal, and whether the model is 90% sure of its direction. */
export function whatItLearned(examples: Example[], model: Model): Learned[] {
  const row = (key: string, value: boolean, has: (e: Example) => boolean): Learned => {
    const i = PRIOR.findIndex((p) => p.key === key);
    const unit = PRIOR.map((_, j) => (j === i ? 1 : 0));
    const sd = Math.sqrt(forward(model.chol, unit).reduce((s, v) => s + v * v, 0));
    const with_ = examples.filter(has), w = model.mean[i] * (value ? 1 : -1);
    return {
      label: describe(key, value), results: with_.length, positives: with_.filter((e) => e.label === 1).length,
      effect: !model.ready || Math.abs(w) < 1.645 * sd ? "unclear" : w > 0 ? "helps" : "hurts",
    };
  };
  return [
    ...TRADE_KEYS.map((k) => row(k, true, (e) => e.trades.includes(k))),
    ...SIGNAL_KEYS.flatMap((k) => [true, false].map((v) => row(k, v, (e) => e.signals[k] === v))),
    ...FRESH.map((k) => row(k, true, (e) => (e.fresh?.[k] ?? 0) > 0)),
  ].filter((r) => r.results > 0);
}

/* ── which approach to use ──────────────────────────────────────────────── */

export type PlayModel = Posterior & { ids: string[]; examples: Example[]; results: number; positives: number; ready: boolean };

/** Outcomes store "id@version". A reworded play keeps what its earlier versions taught. */
const playId = (tag: string) => tag.split("@")[0];

/** One weight per play, plus one per play and trade, so a trade with few results leans on the play's overall record. */
const encodePlay = (ids: string[], id: string, trades: TradeKey[]) =>
  ids.flatMap((p) => [p === id ? 1 : 0, ...TRADE_KEYS.map((t) => (p === id && trades.includes(t) ? 1 : 0))]);

/**
 * What each play adds, by trade, on top of how promising the business already
 * was. Without that offset, a play used on the best prospects would look like
 * the best play.
 */
export function learnPlays(examples: Example[], model: Model, ids: string[]): PlayModel {
  const used = examples.filter((e) => e.play && ids.includes(playId(e.play)));
  const prior = ids.flatMap((id) => [id, ...TRADE_KEYS.map((t) => `${id}:${t}`)]).map((key) => ({ key, mean: 0, sd: 0.7 }));
  const positives = used.filter((e) => e.label === 1).length;
  return {
    ...fit(prior, used.map((e) => encodePlay(ids, playId(e.play!), e.trades)), used.map((e) => e.label), used.map((e) => dot(model.mean, encode(e)))),
    ids, examples: used, results: used.length, positives, ready: enough(used.length, positives),
  };
}

export type Recommendation = { play: Play; reason: string; learning: boolean };

/**
 * Thompson sampling over the plays the law and the fit allow. A play made for a
 * signal this business shows starts well ahead, so one early result can't
 * scatter the suggestions. With no results that, then
 * the list's own order, decides.
 */
export function recommendPlay(c: Candidate, allowed: Play[], signals: string[], model: PlayModel, rand: () => number): Recommendation | null {
  if (!allowed.length) return null;
  const weights = model.results ? draw(model, rand) : model.mean;
  const matched = (p: Play) => signals.find((s) => p.fits.signals?.includes(s));
  const score = (p: Play) => dot(weights, encodePlay(model.ids, p.id, c.trades)) + (matched(p) ? 1 : 0);
  const play = [...allowed].sort((a, b) => score(b) - score(a))[0];

  const why = matched(play);
  const fits = why ? `Fits because: ${SIGNAL_KINDS[why as SignalKind].label.toLowerCase()}.` : "A general approach allowed for this kind of business and country.";
  const trade = c.trades.map((t) => TRADES[t].label).join("/") || "these businesses";
  const same = model.examples.filter((e) => playId(e.play!) === play.id && e.trades.some((t) => c.trades.includes(t)));
  const yes = same.filter((e) => e.label === 1).length;
  const learning = !model.ready || same.length < 10;
  return {
    play, learning,
    reason: `${fits} ${learning ? `Still learning whether it works for ${trade}` : `For ${trade}`}: ${yes} of ${same.length} said yes so far.`,
  };
}
