for (const k of Object.keys(process.env)) if (k.startsWith("TWILIO_") || k === "SMTP_HOST" || k === "ANTHROPIC_API_KEY") delete process.env[k];

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { config, middleware } from "@/middleware";
import type { LlmProvider } from "@/server/agent/providers";
import { advise, seeded, type Result } from "@/server/audience/learn";
import { buildPlan, campaignBrief, cautionsFor, readBrief, sensitiveTrait, type Brief } from "@/server/audience/plan";
import { CHANNELS, LISTENING, PLACES, PLAYBOOK_VERSION, TRADES } from "@/server/audience/playbook";
import { sendToMetaCapi } from "@/server/features/conversions";
import { getOwnJobs, situationOf } from "@/server/audience/own";
import { exportAudience, recommendedAdConsent, recordAdConsent } from "@/server/audience/seeds";
import { arrivedShare, getAdvice, getBrief, getResults, loadResults, parseCsv, saveBrief, saveResults } from "@/server/audience/store";
import { suggestWording } from "@/server/audience/suggest";
import { isProtected } from "@/server/auth/session";
import { appointments, channelAccounts, contacts, db, events, leads, tenants } from "@/server/db";
import { eraseContact } from "@/server/features/erasure";
import { testSlug } from "./test-tenant";

/**
 * The audience planner: plans that fit the business, targeting it refuses,
 * who may be exported and in what format, and a learner that follows sales.
 *
 *   npm run audience:test
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const CLOTHES = { kind: "online_store", sells: "Heavyweight cotton t-shirts and hoodies", price: "60", marginPct: "50", orders: "1", monthlyBudget: "1,000",
  whoBuys: "People replacing thin t-shirts", area: "Ships across the US and Canada", site: "https://example.com", videos: "on" };
const PLUMBER = { kind: "local_service", sells: "Plumbing repairs", price: "450", marginPct: "40", monthlyBudget: "1500",
  whoBuys: "Homeowners with a leak", area: "Boston, 15 miles", site: "https://example.org" };
const brief = (raw: Record<string, unknown>): Brief => {
  const r = readBrief(raw);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.brief;
};

/** Spend money month by month against known true sale rates, and add up the sales. */
function simulate(rates: number[], clicksPerUnit: number[], learner: boolean, seed: number) {
  const random = seeded(seed);
  const poisson = (mean: number) => { let n = 0, p = Math.exp(-mean); for (let u = random(), c = p; u > c && n < 1000; c += p) p *= mean / ++n; return n; };
  const queue = rates.map((_, i) => `t${i}`), worth = 30, price = 60, budget = 600;
  const results: Result[] = [];
  let sales = 0, last = queue.map(() => 1 / queue.length);
  for (let m = 1; m <= 10; m++) {
    if (learner && m > 1) {
      const a = advise({ queue, slots: queue.length, results, price, worth, budget, random });
      last = queue.map((q) => (a.rows.find((r) => r.arm === q)?.budget ?? 0) / budget);
    }
    queue.forEach((arm, i) => {
      const spend = last[i] * budget;
      if (!spend) return;
      const n = poisson(spend * rates[i]);
      sales += n;
      results.push({ arm, start: `2026-${String(m).padStart(2, "0")}-01`, end: `2026-${String(m).padStart(2, "0")}-28`, spend, clicks: Math.round(spend * clicksPerUnit[i]), leads: 0, sales: n, revenue: n * price });
    });
  }
  return { sales, last };
}

/**
 * A year of monthly budgets against known true returns (1 = breaks even). Each sale
 * arrives an average of a week late, and the owner brings every month's figures up to date.
 * Returns expected profit, so luck in the last month doesn't decide the comparison.
 */
function year(returns: number[], budget: number, learner: boolean, seed: number) {
  const random = seeded(seed), worth = 100, price = 250, perTest = 300;
  const poisson = (mean: number) => { let n = 0, p = Math.exp(-mean); for (let u = random(), c = p; u > c && n < 1000; c += p) p *= mean / ++n; return n; };
  const queue = returns.map((_, i) => `t${i}`), slots = Math.max(1, Math.min(6, queue.length, Math.floor(budget / perTest)));
  const runs: { arm: number; month: number; spend: number; sold: number[] }[] = [];
  const by = (d: number) => (d < 0 ? 0 : 1 - Math.exp(-Math.floor(d) / 7));
  for (let m = 0; m < 12; m++) {
    const now = m * 30;
    let plan = queue.map((_, i) => (i < slots ? Math.min(budget, learner ? slots * perTest : budget) / slots : 0));
    if (learner && m) {
      const a = advise({
        queue, slots, price, worth, budget, random: seeded(seed * 31 + m),
        results: runs.map((r) => { const n = r.sold.filter((d) => d <= now).length; return { arm: queue[r.arm], start: String(r.month * 30), end: "", spend: r.spend, clicks: 0, leads: 0, sales: n, revenue: n * price }; }),
        arrived: (r) => Array.from({ length: 30 }, (_, d) => by(now - Number(r.start) - d)).reduce((x, y) => x + y, 0) / 30,
      });
      plan = queue.map((q) => a.rows.find((r) => r.arm === q)?.budget ?? 0);
    }
    plan.forEach((spend, arm) => {
      if (spend) runs.push({ arm, month: m, spend, sold: Array.from({ length: poisson((spend / worth) * returns[arm]) }, () => now + random() * 30 - Math.log(1 - random()) * 7) });
    });
  }
  return runs.reduce((n, r) => n + r.spend * (returns[r.arm] - 1), 0);
}

async function main() {
  console.log("\nA clothing brand and a plumber get different plans");
  const shirt = buildPlan(brief(CLOTHES)), pipe = buildPlan(brief(PLUMBER));
  check("both have 3 to 6 buyer groups", [shirt, pipe].every((p) => p.segments.length >= 3 && p.segments.length <= 6), `${shirt.segments.length} and ${pipe.segments.length}`);
  check("each group has 1 to 3 channels", [shirt, pipe].every((p) => p.segments.every((s) => s.plays.length >= 1 && s.plays.length <= 3)));
  check("the clothing brand tests creators; the plumber doesn't", shirt.first.tests.some((t) => t.channelId === "tiktok_creator") && !pipe.queue.some((t) => t.channelId.startsWith("tiktok")));
  check("the plumber starts with people searching now", pipe.first.tests[0].id === "urgent.google_search.now", pipe.first.tests[0].id);
  check("clothing plans deal with fit; plumbing plans don't", JSON.stringify(shirt.segments).includes("Will it fit me?") && !JSON.stringify(pipe.segments).includes("Will it fit me?"));
  check("the test budget fits the monthly budget", shirt.first.total <= 1000 && pipe.first.total <= 1500, `${shirt.first.tests.length} tests for ${shirt.first.total}, ${pipe.first.tests.length} for ${pipe.first.total}`);
  check("a stop amount is three times what a customer is worth", shirt.perTest === 90 && pipe.perTest === 540);
  const tiny = buildPlan(brief({ ...PLUMBER, monthlyBudget: "100" }));
  check("a budget too small for one test says how long it takes", tiny.first.tests.length === 1 && tiny.first.months === 6, `${tiny.first.months} months`);
  check("no budget means no paid tests", buildPlan(brief({ ...CLOTHES, monthlyBudget: "" })).first.tests.length === 0);
  check("test codes are unique", new Set(shirt.queue.map((t) => t.id)).size === shirt.queue.length);
  const copy = campaignBrief(brief(CLOTHES), shirt, [{ test: shirt.first.tests[0], budget: 90 }]);
  const urgent = buildPlan(brief({ ...PLUMBER, sells: "Emergency plumbing", monthlyBudget: "1700" }));
  check("an emergency plumber tests urgent jobs first, in two places", urgent.first.tests.slice(0, 2).map((t) => t.id).join() === "urgent.google_search.now,urgent.google_local.now", urgent.first.tests.map((t) => t.id).join(", "));
  const HEATING = { ...PLUMBER, sells: "Furnace replacement", price: "9500", marginPct: "30", monthlyBudget: "4000", whoBuys: "Homeowners whose furnace is 15 years old" };
  const heat = buildPlan(brief(HEATING));
  check("a firm selling replacements starts with planned jobs, not breakdowns", heat.queue[0].id === "planned.google_search.cost" && heat.queue[1].segment.id === "planned", heat.queue[0].id);
  check("search words fit the trade, not just \"near me\"", urgent.queue[0].segment.words.includes("burst pipe repair") && heat.queue[0].segment.words.includes("furnace replacement cost"));
  check("when one sale needs more than a month's budget, it says how to judge progress", heat.notes.some((n) => n.includes("cost of each booked visit")));
  const text = campaignBrief(brief(HEATING), heat, [{ test: heat.queue[0], budget: 4000 }]);
  check("a search brief has words to leave out, and no creator or film", /Leave out searches with: jobs/.test(text) && !/Creator|Show:/.test(text));
  check("Google's own local adverts are one test, with nothing to write", pipe.queue.filter((t) => t.channelId === "google_local").length === 1
    && !campaignBrief(brief(PLUMBER), pipe, [{ test: pipe.queue.find((t) => t.channelId === "google_local")!, budget: 540 }]).includes("Opening line"));
  check("a search-only plan doesn't ask for videos", !tiny.notes.some((n) => n.includes("videos")));
  console.log("\nOther kinds of business");
  const other = (kind: string, sells: string, whoBuys = "") => buildPlan(brief({ ...PLUMBER, kind, sells, whoBuys }));
  for (const [kind, sells, field, first] of [
    ["local_service", "Dog walking", "pet_walking", "regular"], ["local_service", "Wedding photography with free quotes", "events", "date"], ["local_place", "MOT, servicing and car repairs", "car_repair", "regular"],
    ["local_service", "Lettings and property management", "lettings", "deciding"], ["local_service", "Mobile dog grooming, same-day visits", "pet_grooming", "regular"], ["local_place", "Hair salon", "salon", "regular"],
    ["local_service", "House removals", "removals", "date"], ["local_service", "Cleaning for letting agents", "cleaning_gardens", "regular"], ["local_service", "Driving lessons", "lessons", "date"], ["local_place", "Self storage units", "storage", "date"],
    ["local_service", "Mobile notary", undefined, "deciding"], ["local_service", "IT support", undefined, "deciding"],
  ] as const) {
    const plan = other(kind, sells), text = plan.queue.filter((t) => t.channelId === "google_search").map((t) => campaignBrief(brief({ ...PLUMBER, kind, sells }), plan, [{ test: t, budget: 540 }])).join("\n");
    check(`${sells}: starts with "${first}", nothing just broke`, plan.trade?.id === field && plan.queue[0].segment.id === first && !plan.segments.some((s) => s.id === "urgent" || s.id === "planned") && !/emergency/i.test(text),
      `${plan.trade?.id} ${plan.segments.map((s) => s.id)}`);
    check("… 3 to 6 groups, and somewhere free to meet people", plan.segments.length >= 3 && plan.segments.length <= 6 && plan.places.length >= 3);
  }
  for (const [sells, id] of [["Garage door repair", "urgent"], ["Garage conversions", undefined], ["Drain cleaning", "urgent"], ["Locksmith", "urgent"], ["Roof repairs", "urgent"], ["Furnace repair", "urgent"]] as const)
    check(`${sells} is still home repair`, other("local_service", sells).trade?.segments === undefined && (!id || other("local_service", sells).queue[0].segment.id === id), other("local_service", sells).queue[0].id);
  check("an owner's words about a breakdown count, when the work is unnamed", other("local_service", "Handy help at home", "People with a leak").queue[0].segment.id === "urgent");
  check("how the owner describes the buyer still decides", other("local_service", "Dog walking", "People going on holiday").queue[0].segment.id === "date" && other("local_place", "Hair salon", "Unhappy with their last salon").queue[0].segment.id === "switching");
  check("every situation that is searched for has the field's own words", TRADES.every((f) => f.places.length >= 3 && (f.segments ?? []).every((id) => id === "repeat" || (f.words[id]?.length ?? 0) >= 2)));
  const lessons = other("local_service", "Driving lessons"), course = campaignBrief(brief({ ...PLUMBER, sells: "Driving lessons" }), lessons, [{ test: lessons.queue.find((t) => t.channelId === "google_search")!, budget: 540 }]);
  check("what it sells isn't on its own list of words to leave out", /Leave out searches with: jobs/.test(course) && !/with:[^.]*\bcourse\b/.test(course), course.match(/Leave out[^.]*/)?.[0]);
  check("an online shop that sells pet or hair things is still a shop", other("online_store", "Dog grooming brushes").trade === null && PLACES.online_store.length === 0 && other("online_store", "Dog grooming brushes").places.length === 0);

  const trip = buildPlan(brief({ ...CLOTHES, whoBuys: "Women packing for a summer trip" }));
  check("a shop's description of its buyers decides what it tests first", trip.queue[0].segment.id === "occasion" && shirt.queue[0].segment.id === "replacing", trip.queue[0].id);
  check("search words for a shop always carry the product", campaignBrief(brief(CLOTHES), shirt, [{ test: shirt.queue.find((t) => t.channelId === "google_search")!, budget: 90 }]).includes("“heavyweight cotton t-shirts and hoodies” together with"));
  check("the campaign brief carries the area, stop rule and test code", copy.includes("US and Canada") && copy.includes("$90") && copy.includes(shirt.first.tests[0].id));
  const doc = readFileSync("docs/AUDIENCE_RESEARCH.md", "utf8");
  check("every rule cites a section that exists", [...Object.values(CHANNELS), LISTENING].every((c) => doc.includes(`### ${c.source} `)));
  check("the doc and the rules are the same version", doc.includes(`version ${PLAYBOOK_VERSION}`));

  console.log("\nSensitive targeting is refused");
  for (const [text, trait] of [
    ["People with diabetes", "health"], ["Muslim women", "religion"], ["Black men in Atlanta", "ethnicity"], ["gay couples", "sexuality"],
    ["people in debt", "finances"], ["teenagers who like skating", "under-18s"], ["girls 13-17", "under-18s"], ["16 year olds", "under-18s"], ["a house with 15 year olds", "under-18s"], ["15 year old girls", "under-18s"],
  ]) check(`"${text}"`, sensitiveTrait(text) === trait, String(sensitiveTrait(text)));
  for (const text of ["People replacing black jeans", "Parents buying for their kids", "Women 25-40 who travel", "People tired of poor fit", "Buyers of size 10 to 14", "Homeowners whose furnace is 15 years old", "people with a 12-year-old boiler"]) {
    check(`"${text}" is allowed`, sensitiveTrait(text) === null, String(sensitiveTrait(text)));
  }
  const refused = readBrief({ ...CLOTHES, whoBuys: "Christian teenagers" });
  check("the brief form refuses it with a reason", !refused.ok && Boolean(refused.errors.whoBuys));
  check("housing, jobs and credit are flagged", cautionsFor("Apartments and homes for rent")[0]?.category === "housing" && cautionsFor("Recruitment for warehouses")[0]?.category === "jobs" && cautionsFor("Car loans")[0]?.category === "credit and finance");
  check("a product that reveals a trait bars customer lists; children's shoes don't", cautionsFor("Wigs for cancer patients")[0]?.noLists === true && !cautionsFor("Kids' shoes").length);
  check("t-shirts are not", cautionsFor(CLOTHES.sells).length === 0);

  console.log("\nAI wording is filtered, and never required");
  const fake = (text: string, productionGrade = true) => ({ id: "fake", model: "fake", productionGrade, costUsd: () => 0,
    complete: async () => ({ text, toolCalls: [], stopReason: "end_turn" as const, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } }) }) as LlmProvider;
  const ideas = await suggestWording(brief(CLOTHES), shirt, fake('[{"segment":"gift","hooks":["A gift they will wear","Loved by 9 in 10","Perfect for diabetics"],"words":["gift for him"]},{"segment":"nope","hooks":["Hello there"],"words":[]}]'));
  check("figures, sensitive traits and unknown groups are dropped", JSON.stringify(ideas) === '[{"segment":"gift","hooks":["A gift they will wear"],"words":["gift for him"]}]', JSON.stringify(ideas));
  check("a broken reply gives nothing", (await suggestWording(brief(CLOTHES), shirt, fake("Sorry"))) === null);
  check("a development model is not used", (await suggestWording(brief(CLOTHES), shirt, fake("[]", false))) === null);

  console.log("\nThe learner follows sales");
  let learned = 0, even = 0, wins = 0, share = 0;
  const SEEDS = 20, rates = [0.02, 0.03, 0.08, 0.025];
  for (let s = 1; s <= SEEDS; s++) {
    const a = simulate(rates, [1, 1, 1, 1], true, s), b = simulate(rates, [1, 1, 1, 1], false, s);
    learned += a.sales; even += b.sales; share += a.last[2] / SEEDS;
    if (a.sales > b.sales) wins++;
  }
  check("it sells more than an even split", learned > even * 1.2 && wins >= 18, `${learned} against ${even} sales, ahead in ${wins} of ${SEEDS}`);
  check("most of the last budget is on the best test", share > 0.6, `${Math.round(share * 100)}%`);
  const base = { queue: ["a", "b"], slots: 2, price: 60, worth: 30, budget: 1000 };
  const r = (arm: string, spend: number, clicks: number, sales: number): Result => ({ arm, start: "2026-11-01", end: "2026-11-30", spend, clicks, leads: clicks / 10, sales, revenue: sales * 60 });
  const bait = advise({ ...base, results: [r("a", 300, 5000, 0), r("b", 300, 60, 20)] });
  check("clicks without sales don't win", bait.leader === "b" && bait.status === "clear" && bait.rows.find((x) => x.arm === "a")!.paused);
  check("a stopped test gets nothing", bait.rows.find((x) => x.arm === "a")!.budget === 0);
  const close = advise({ ...base, results: [r("a", 300, 90, 18), r("b", 300, 90, 20)] });
  check("a near tie is not called a winner, and both keep running", close.status === "leaning" && close.rows.every((x) => x.budget > 50), close.rows.map((x) => x.budget).join(" and "));
  check("the split adds up to the budget", close.rows.reduce((n, x) => n + x.budget, 0) === 1000);
  const few = advise({ ...base, results: [r("a", 50, 90, 1), r("b", 50, 90, 2)] });
  check("a few sales is not enough data", few.status === "not_enough" && few.leader === null && few.rows[0].budget === few.rows[1].budget);
  check("no results means untested", advise({ ...base, results: [] }).status === "untested");
  const dead = advise({ ...base, results: [r("a", 300, 90, 0), r("b", 300, 90, 0)] });
  check("when everything fails it says stop, and spends nothing", dead.status === "all_stopped" && dead.total === 0);
  check("a test isn't stopped before late sales can arrive", !advise({ ...base, results: [r("a", 300, 90, 0), r("b", 300, 90, 9)], arrived: () => 0.1 }).rows.some((x) => x.paused));
  const freed = advise({ ...base, queue: ["a", "b", "c"], results: [r("a", 300, 90, 0), r("b", 300, 90, 15)] });
  check("a stopped test makes room for the next idea", freed.rows.some((x) => x.arm === "c" && x.budget > 0));

  const held = advise({ ...base, results: [r("a", 90, 50, 0), r("b", 90, 50, 0)], arrived: () => 0.7 });
  check("tests that have spent their money wait for late sales instead of spending more", held.status === "waiting" && held.total === 0 && held.rows.every((x) => x.waiting && !x.paused));
  const partly = advise({ ...base, results: [r("a", 60, 50, 0), r("b", 90, 50, 1)] });
  check("a test without sales gets only what its verdict still needs", partly.rows.find((x) => x.arm === "a")!.budget === 30, partly.rows.map((x) => `${x.arm} ${x.budget}`).join(", "));
  const solo = { ...base, queue: ["a", "b"], slots: 1, budget: 90 };
  const alone = advise({ ...solo, results: [r("a", 300, 90, 30)] });
  check("one test at a time can still be found to pay", alone.status === "clear" && alone.rows.length === 1 && alone.total === 90, alone.status);
  const unsure = advise({ ...solo, results: [r("a", 300, 90, 11)] });
  check("one that only might pay lets the next idea in", unsure.rows.some((x) => x.arm === "b" && x.budget > 0), unsure.status);
  const next = advise({ ...base, queue: ["a", "b", "c"], results: [r("a", 300, 90, 0), r("b", 300, 90, 0)] });
  check("when the running tests fail but ideas are left, it moves on to those", next.status === "next_ideas" && next.total === 90 && next.rows.find((x) => x.arm === "c")!.budget === 90);
  const recent = (share: number) => advise({ ...base, results: [r("a", 300, 90, 15), { ...r("b", 300, 90, 10), start: "2026-12-01" }], arrived: (x) => (x.start === "2026-12-01" ? share : 1) }).rows.find((x) => x.arm === "b")!.pBest;
  check("a recent test isn't marked down for sales still to come", recent(0.6) > recent(1) + 0.1, `${recent(0.6).toFixed(2)} against ${recent(1).toFixed(2)}`);
  let sane = true;
  for (const extreme of [{ worth: 0.01, budget: 0 }, { worth: 0.01, budget: 1e7 }, { worth: 1e6, budget: 1 }]) {
    for (const results of [[], [r("a", 0, 5, 0)], [r("a", 0, 0, 3)], [r("a", 1e7, 0, 0), r("b", 0.01, 1, 900)]]) {
      const a = advise({ ...base, ...extreme, results, arrived: () => 0 });
      const sum = a.rows.reduce((n, x) => n + x.budget, 0);
      if (!a.rows.every((x) => [x.budget, x.pBest, x.pProfit, x.profit].every(Number.isFinite)) || sum !== a.total || sum > extreme.budget) { sane = false; console.log(JSON.stringify({ extreme, a })); }
    }
  }
  check("zero spend, zero budget and huge figures give finite budgets that add up", sane);

  console.log("\nA simulated year with late sales, where the best test is known");
  for (const [name, returns, budget, least] of [
    ["best test is among the first three", [0.5, 2, 1, 0.8, 1.2, 0.6], 900, 1],
    ["best test is sixth in the queue", [0.5, 0.9, 1.1, 0.8, 0.6, 2.5, 0.7, 0.5], 900, 1],
    ["budget for one test at a time", [1.2, 0.5, 2.5, 0.8, 0.6], 300, 1],
    ["nothing pays", [0.4, 0.5, 0.3, 0.6, 0.5, 0.4], 900, 1],
    ["everything is equal", [1.3, 1.3, 1.3, 1.3], 900, 0],
  ] as const) {
    let smart = 0, flat = 0;
    for (let i = 1; i <= 25; i++) { smart += year([...returns], budget, true, i) / 25; flat += year([...returns], budget, false, i) / 25; }
    check(least ? `${name}: beats an even split` : `${name}: no gain, and no harm`, least ? smart > flat + budget : Math.abs(smart - flat) < budget / 10, `profit ${Math.round(smart)} against ${Math.round(flat)}`);
  }

  const slug = await testSlug("audience-test");
  const [one, two] = await db.insert(tenants).values(["a", "b"].map((x) => ({ name: "Plain Cotton", slug: `${slug}-${x}`, country: "US", settings: { businessName: "Plain Cotton" } }))).returning();
  try {
    console.log("\nBrief and results are saved per business");
    check("the brief is saved", (await saveBrief(one.id, CLOTHES)).ok && (await getBrief(one.id))?.sells === CLOTHES.sells);
    check("another business doesn't see it", (await getBrief(two.id)) === null);
    const t = shirt.queue[0].id, u = shirt.queue[1].id;
    const csv = parseCsv(`test,start,end,spend,clicks,leads,sales,revenue\n${t},2026-11-01,2026-11-30,"1,250.50",400,0,3,180\n${u},2026-11-01,2026-11-30,200,90,0,8,\n`);
    const save = (rows: Record<string, string>[]) => saveResults(one.id, rows, shirt, 60, "2027-01-01");
    check("a pasted sheet is saved", csv.ok && (await save(csv.rows)).ok);
    const saved = await getResults(one.id);
    check("amounts with commas are read, and blank revenue uses the usual price", saved.find((x) => x.arm === t)?.spend === 1250.5 && saved.find((x) => x.arm === u)?.revenue === 480);
    const line = { test: t, start: "2026-11-01", end: "2026-11-30", spend: "100", sales: "2" };
    check("the same dates replace, not add", (await save([line])).ok && (await getResults(one.id)).filter((x) => x.arm === t).map((x) => x.spend).join() === "100");
    check("overlapping dates are refused", !(await save([{ ...line, start: "2026-11-15" }])).ok);
    check("future dates, unknown tests, negatives and impossible dates are refused", (await Promise.all([
      { ...line, end: "2027-02-01" }, { ...line, test: "nope" }, { ...line, spend: "-5" }, { ...line, start: "2026-02-31" },
    ].map((x) => save([x])))).every((x) => !x.ok));
    check("one bad row saves none", !(await save([{ ...line, spend: "999" }, { ...line, test: "nope" }])).ok && !(await getResults(one.id)).some((x) => x.spend === 999));
    check("another business sees no results", (await getResults(two.id)).length === 0);
    const advice = await getAdvice(one.id, brief(CLOTHES), shirt, await getResults(one.id));
    check("the advice reads the saved results", advice.rows.find((x) => x.arm === u)?.sales === 8, advice.status);
    check("zeros take an entry out", (await save([{ ...line, spend: "0", sales: "0" }])).ok && !(await getResults(one.id)).some((x) => x.arm === t));

    check("a result entered the day its adverts ended counts as part-arrived, and later as complete", (() => {
      const flat = { cdf: Array.from({ length: 121 }, (_, d) => Math.min(1, d / 10)), medianDays: 5, p90Days: 9, sampleSize: 99 };
      const row = (entered: string) => arrivedShare({ ...r("x", 1, 1, 1), start: "2026-11-01", end: "2026-11-10", entered: Date.parse(entered) }, flat);
      return Math.abs(row("2026-11-10T20:00:00Z") - 0.45) < 0.01 && row("2026-12-01") === 1;
    })());
    await saveBrief(one.id, { ...CLOTHES, sells: "Leather belts" });
    const belts = await loadResults(one.id, await getBrief(one.id));
    check("results for t-shirts don't steer a plan for belts", belts.current.length === 0 && belts.other === 1);
    await saveBrief(one.id, { ...CLOTHES, sells: "heavyweight cotton T-shirts, and hoodies!", price: "65" });
    await saveBrief(one.id, { ...CLOTHES, price: "65" });
    check("changing the price keeps them", (await getResults(one.id, await getBrief(one.id))).length === 1);

    console.log("\nThe business's own jobs inform the plan");
    const now = new Date("2027-01-01T12:00:00Z"), days = (n: number) => new Date(now.getTime() - n * 86400_000);
    const job = async (tenantId: string, n: number, service: string, value: number | null, source: string, urgency: string | null, status: "won" | "lost" = "won", from = 0) => {
      const c = await db.insert(contacts).values(Array.from({ length: n }, (_, i) => ({ tenantId, displayName: `Own ${service} ${from + i}` }))).returning();
      await db.insert(leads).values(c.map((x, i) => ({ tenantId, contactId: x.id, status, service, source, urgency, sourceChannel: "voice" as const, estimatedValue: value === null ? null : String(value + i), createdAt: days(40 + i) })));
      return c;
    };
    const work = brief({ ...PLUMBER, sells: "Heating and cooling" });
    await job(two.id, 4, "AC repair", 300, "facebook_lead_ad", "emergency");
    check("four customers are too few to say anything", (await getOwnJobs(two.id, work, now)) === null);
    const sixth = await job(two.id, 8, "AC repair", 300, "facebook_lead_ad", "emergency", "won", 4);
    await job(two.id, 6, "Furnace replacement", 9000, "google_lsa", "this_month");
    await job(two.id, 3, "Duct cleaning", 200, "thumbtack", null);
    await job(two.id, 19, "AC repair", 300, "facebook_lead_ad", "emergency", "lost");
    await job(one.id, 9, "Boiler swap", 7000, "website", null);
    await db.insert(appointments).values(Array.from({ length: 3 }, () => ({ tenantId: two.id, contactId: sixth[0].id, service: "Secret visit", status: "completed" as const, startsAt: days(20), endsAt: days(20) })));
    await db.update(tenants).set({ settings: { ...two.settings, sourceSpend: { facebook_lead_ad: 9000, google_lsa: 600 } } }).where(eq(tenants.id, two.id));
    const own = (await getOwnJobs(two.id, work, now))!;
    check("repairs are more common, but replacements are worth more, so they lead", own.situations.map((s) => `${s.id} ${s.jobs}`).join() === "urgent 12,planned 6" && own.evidence.segments.join() === "planned,urgent", JSON.stringify(own.situations));
    check("a group of three customers is never shown, nor one customer's three visits", !/Duct|Thumbtack|Secret/i.test(JSON.stringify(own)), JSON.stringify(own.services));
    check("another business's jobs never appear", !JSON.stringify(own).includes("Boiler") && own.completed === 24, `${own.completed} jobs`);
    check("no name or id is in the result", !/Own |[0-9a-f]{8}-[0-9a-f]{4}/.test(JSON.stringify(own)));
    check("the share of enquiries that become jobs is right", Math.abs(own.closeRate! - 21 / 40) < 1e-9, String(own.closeRate));
    check("a source that costs more than its jobs are worth is moved back", own.evidence.costly.join() === "meta_broad" && own.evidence.works.join() === "google_local", JSON.stringify(own.sources));
    const steered = buildPlan(work, own.evidence), plain = buildPlan(work);
    check("the plan starts from what sells", plain.queue[0].segment.id === "urgent" && steered.queue[0].segment.id === "planned", `${plain.queue[0].id} becomes ${steered.queue[0].id}`);
    check("what the owner says they sell still comes first", buildPlan(brief({ ...PLUMBER, sells: "Emergency plumbing" }), own.evidence).queue[0].segment.id === "urgent");
    check("the same tests exist either way, so results keep their place", [...steered.queue.map((t) => t.id)].sort().join() === [...plain.queue.map((t) => t.id)].sort().join());
    check("a clinic's services are never listed", (await getOwnJobs(two.id, { ...work, sells: "Physiotherapy clinic" }, now))!.services.length === 0);
    check("\"this month\" alone isn't read as planning", situationOf("Furnace repair", "this_month") === null && situationOf("Furnace repair", "emergency") === "urgent" && situationOf("New boiler", "emergency") === "planned");

    console.log("\nOnly people who agreed to ad matching are exported");
    const person = (tenantId: string, name: string, email: string, phone: string | null, extra = {}) => ({ tenantId, displayName: name, primaryEmail: email, primaryPhone: phone, smsConsent: true, emailConsent: true, ...extra });
    const made = await db.insert(contacts).values([
      person(one.id, "Agreed", "John_Smith@gmail.com", "+16505551212"), person(one.id, "Texts only", "texts@example.com", "+16505550101"),
      person(one.id, "Opted out", "out@example.com", "+16505550102", { doNotContact: true }), person(one.id, "Dots", "a.b.c@gmail.com", null),
      person(one.id, "Erased", "gone@example.com", "+16505550103"), person(one.id, "Rejoined", "back@example.com", null),
      person(two.id, "Elsewhere", "other@example.com", "+16505550104"),
    ]).returning();
    await db.insert(leads).values(made.map((c) => ({ tenantId: c.tenantId, contactId: c.id, status: "won" as const, sourceChannel: "sms" as const, estimatedValue: "100" })));
    const b = brief(CLOTHES);
    const none = await exportAudience(one.id, b, "meta", "customers");
    check("consent to texts and email exports nothing, and says why", !none.ok && none.reason.includes("doesn't cover this"));
    const wording = recommendedAdConsent("Plain Cotton");
    const agree = (people: string, w = wording, granted = true) => recordAdConsent(one.id, { people, granted, wording: w, businessName: "Plain Cotton", country: "US" });
    check("text-message wording is refused as ad consent", !(await agree("texts@example.com", "I agree that Plain Cotton may text me offers. Reply STOP to opt out.")).ok);
    const rec = await agree("john_smith@gmail.com\n(650) 555-0102\na.b.c@gmail.com\ngone@example.com\nback@example.com\nother@example.com");
    check("only this business's contacts are matched", rec.ok && rec.value!.matched === 5 && rec.value!.unknown === 1, JSON.stringify(rec));
    const by = (n: string) => made.find((c) => c.displayName === n)!;
    await eraseContact(one.id, by("Erased").id, "test");
    await db.insert(contacts).values(person(one.id, "Erased again", "gone@example.com", null)).returning().then(async ([c]) => {
      await db.insert(leads).values({ tenantId: one.id, contactId: c.id, status: "won", sourceChannel: "sms" });
      await agree("gone@example.com");
    });
    await db.insert(events).values({ tenantId: one.id, contactId: by("Rejoined").id, type: "opt_out", payload: {} });

    // Every request this makes would leave the machine, so none may get that far.
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("{}"); }) as typeof fetch;
    await db.insert(channelAccounts).values({ tenantId: one.id, channel: "instagram", externalAccountId: `ig-${one.slug}`, config: { pixelId: "1" }, credentials: { capiToken: "test" } });
    const booking = { eventName: "Schedule" as const, eventTime: 1, eventId: "appt_test" };
    const refused = await sendToMetaCapi(one.id, by("Texts only").id, booking);
    check("a booking isn't shared with Meta without ad consent", !refused.sent && calls === 0, refused.reason);
    const shared = await sendToMetaCapi(one.id, by("Agreed").id, booking);
    check("with ad consent it is", shared.sent && calls === 1);
    globalThis.fetch = realFetch;

    const sha = (v: string) => createHash("sha256").update(v).digest("hex");
    const meta = await exportAudience(one.id, b, "meta", "customers");
    const lines = meta.ok ? meta.csv.trim().split("\n") : [];
    // The two hashes are the worked examples on Meta's customer information page.
    check("Meta's own example hashes come out", lines.includes("62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f,e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176"));
    check("people who didn't agree, opted out or were erased are left out", lines.length === 3 && !["texts@example.com", "out@example.com", "gone@example.com", "back@example.com"].some((e) => lines.join().includes(sha(e))), `${lines.length - 1} people`);
    check("no readable email or phone is in the file", lines.slice(1).every((l) => /^(?:[0-9a-f]{64})?,(?:[0-9a-f]{64})?$/.test(l)));
    const google = await exportAudience(one.id, b, "google", "customers");
    check("Google: plus sign kept, Gmail dots dropped", google.ok && google.csv.startsWith("Email,Phone\n") && google.csv.includes(sha("+16505551212")) && google.csv.includes(sha("abc@gmail.com")));
    check("a list below the platform's minimum is flagged", google.ok && Boolean(google.warning));
    const tt = await exportAudience(one.id, b, "tiktok_phone", "customers");
    check("TikTok: one hashed phone per line, plus sign kept", tt.ok && tt.csv === `Phone_SHA256\n${sha("+16505551212")}\n`);
    await agree("a.b.c@gmail.com", "Plain Cotton may share my email with Meta to show me adverts.");
    const named = await exportAudience(one.id, b, "google", "customers");
    check("agreeing to Meta isn't agreeing to Google", named.ok && named.people === 1);
    await agree("john_smith@gmail.com", "", false);
    check("withdrawing takes them out", !(await exportAudience(one.id, b, "google", "customers")).ok);
    check("a clinic's list is never exported", !(await exportAudience(one.id, { ...b, sells: "Dental clinic" }, "meta", "customers")).ok);
    check("another business can't export these people", !(await exportAudience(two.id, b, "meta", "customers")).ok);

    console.log("\n/audience is behind the owner's sign-in");
    process.env.ADMIN_PASSWORD = "test-only";
    const res = await middleware(new NextRequest("http://app.local/audience"));
    check("the page asks for sign-in", res.status === 307 && Boolean(res.headers.get("location")?.includes("/login")));
    check("the middleware runs on it", config.matcher.includes("/audience/:path*") && isProtected("/audience") && !isProtected("/audiences"));
  } finally {
    await db.delete(tenants).where(inArray(tenants.id, [one.id, two.id]));
  }
  check("test rows are cleaned up", !(await db.query.events.findFirst({ where: eq(events.tenantId, one.id) })));

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
