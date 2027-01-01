import { STOP_MULTIPLE } from "./plan";

/**
 * Where the next budget should go, by Thompson sampling over the plan's tests.
 *
 * Sales are counted per unit of spend: sales ~ Poisson(rate x spend), with a
 * Gamma prior worth one sale at break-even cost, so an untried test starts as
 * "might just pay for itself". A test's share is how often it comes out most
 * profitable across random draws. Sales that haven't had time to arrive shrink
 * the spend they are judged against, so a recent test isn't marked down for
 * being recent. Clicks and leads are shown to the owner but
 * never scored: an advert that draws clicks and no sales must not win.
 */

export type Totals = { spend: number; clicks: number; leads: number; sales: number; revenue: number };
export type Result = Totals & { arm: string; start: string; end: string };
export type Status = "untested" | "not_enough" | "waiting" | "next_ideas" | "leaning" | "clear" | "all_stopped";

export type Row = Totals & {
  arm: string;
  profit: number;
  /** Chance it earns back more than it costs, and chance it is the best of those running. */
  pProfit: number;
  pBest: number;
  paused: boolean;
  /** Spent its test money with no sale, but late sales could still come. Spends nothing until they have had time. */
  waiting: boolean;
  budget: number;
};
export type Advice = { status: Status; leader: string | null; rows: Row[]; total: number };

const DRAWS = 4000;
const EXPLORE = 0.1;
/** Below this, a lead is as likely to be luck as anything else. */
const MIN_SALES = 5;
/** Order values are averaged with this many typical orders, so one large sale can't carry a test. */
const VALUE_PRIOR = 5;
/** Never assume more than half the sales are still to come: that would turn a guess about delay into a winner. */
const MIN_ARRIVED = 0.5;

/** Small seeded generator: the same results must give the owner the same advice on every visit. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Marsaglia and Tsang's method. Shape is always 1 or more here. */
function gamma(shape: number, random: () => number): number {
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    const v = (1 + c * x) ** 3;
    if (v > 0 && Math.log(1 - random()) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}

/** Whole amounts that add up to exactly `total`. */
function split(total: number, shares: number[]): number[] {
  const raw = shares.map((s) => s * total);
  const out = raw.map(Math.floor);
  const byRemainder = raw.map((r, i) => [r - out[i], i] as const).sort((a, b) => b[0] - a[0]);
  for (let left = Math.round(total) - out.reduce((a, b) => a + b, 0), k = 0; left > 0; left--, k++) out[byRemainder[k % out.length][1]]++;
  return out;
}

export function advise(opts: {
  /** Test ids in the order to try them. */
  queue: string[];
  /** How many run at once. */
  slots: number;
  results: Result[];
  price: number;
  /** What one new customer is worth before advertising. */
  worth: number;
  budget: number;
  /** Share of a result's eventual sales that had arrived when it was entered, 0 to 1. */
  arrived?: (r: Result) => number;
  random?: () => number;
}): Advice {
  const { queue, slots, results, price, worth, budget, arrived = () => 1, random = seeded(20270101) } = opts;
  const perTest = STOP_MULTIPLE * worth;

  const posterior = queue.map((arm) => {
    const mine = results.filter((r) => r.arm === arm);
    const sum = (f: (r: Result) => number) => mine.reduce((n, r) => n + f(r), 0);
    const t = { spend: sum((r) => r.spend), clicks: sum((r) => r.clicks), leads: sum((r) => r.leads), sales: sum((r) => r.sales), revenue: sum((r) => r.revenue) };
    // shortcut: order value enters as an average, not a distribution; model its spread if orders vary widely.
    const value = worth * ((VALUE_PRIOR * price + t.revenue) / ((VALUE_PRIOR + t.sales) * price));
    const judged = sum((r) => r.spend * Math.max(MIN_ARRIVED, arrived(r)));
    const draws = Array.from({ length: DRAWS }, () => (gamma(1 + t.sales, random) / (worth + judged)) * value);
    const pProfit = draws.filter((d) => d > 1).length / DRAWS;
    // Judged only on spend old enough for its sales to have come in.
    const paused = sum((r) => r.spend * arrived(r)) >= perTest && pProfit < 0.05;
    return { arm, t, draws, pProfit, paused, waiting: !paused && !t.sales && t.spend >= perTest, profit: t.revenue * (worth / price) - t.spend };
  });

  const tried = posterior.filter((p) => p.t.spend > 0);
  const live = tried.filter((p) => !p.paused);
  const enough = tried.reduce((n, p) => n + p.t.sales, 0) >= MIN_SALES;

  const compare = (among: typeof posterior) => {
    const wins = new Map<string, number>();
    for (let i = 0; i < DRAWS && among.length; i++) {
      const best = among.reduce((a, b) => (b.draws[i] > a.draws[i] ? b : a));
      wins.set(best.arm, (wins.get(best.arm) ?? 0) + 1);
    }
    const pBest = (arm: string) => (wins.get(arm) ?? 0) / DRAWS;
    const leader = live.length ? live.reduce((a, b) => (pBest(b.arm) > pBest(a.arm) ? b : a)) : null;
    return { pBest, leader, clear: enough && leader !== null && leader.t.sales >= MIN_SALES && pBest(leader.arm) >= 0.9 && leader.pProfit >= 0.9 };
  };

  // A stopped test frees its place for the next idea in the queue. So does a full set of finished
  // tests with no clear winner: otherwise a good idea further down the queue is never tried.
  const finished = live.length > 0 && slots > 0 && live.every((p) => p.t.spend >= perTest) && !compare(live).clear;
  const active = [...live, ...posterior.filter((p) => !p.t.spend).slice(0, Math.max(finished ? 1 : 0, slots - live.length))];
  const { pBest, leader, clear } = compare(active);

  const learned = leader !== null && enough;
  // Until there is something to go on, a test gets only what it still needs to reach its verdict.
  const need = active.map((p) => (p.waiting ? 0 : p.t.sales ? perTest : Math.max(0, perTest - p.t.spend)));
  const needed = Math.ceil(need.reduce((a, b) => a + b, 0));
  const status: Status = !tried.length ? "untested"
    : !active.length ? "all_stopped"
    : !live.length ? "next_ideas"
    : learned ? (clear ? "clear" : "leaning")
    : needed ? "not_enough" : "waiting";

  // The full budget is for something that looks like paying for itself.
  const pays = learned && leader.pProfit >= 0.5;
  const total = Math.round(pays ? budget : Math.min(budget, needed));
  const running = active.filter((p) => !p.waiting);
  const shares = pays ? active.map((p) => (p.waiting ? 0 : (1 - EXPLORE) * pBest(p.arm) + EXPLORE / running.length)) : need;
  const sumShares = shares.reduce((a, b) => a + b, 0);
  const budgets = sumShares ? split(total, shares.map((s) => s / sumShares)) : shares;

  const shown = [...active, ...tried.filter((p) => p.paused)];
  return {
    status, total: sumShares ? total : 0, leader: learned ? leader.arm : null,
    rows: shown.map((p) => ({
      arm: p.arm, ...p.t, profit: p.profit, pProfit: p.pProfit, pBest: pBest(p.arm), paused: p.paused, waiting: p.waiting,
      budget: p.paused ? 0 : budgets[active.indexOf(p)],
    })),
  };
}
