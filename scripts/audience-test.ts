for (const k of Object.keys(process.env)) if (k.startsWith("TWILIO_") || k === "SMTP_HOST" || k === "ANTHROPIC_API_KEY") delete process.env[k];

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { config, middleware } from "@/middleware";
import type { LlmProvider } from "@/server/agent/providers";
import { advise, seeded, type Result } from "@/server/audience/learn";
import { buildPlan, campaignBrief, cautionsFor, readBrief, sensitiveTrait, type Brief } from "@/server/audience/plan";
import { CHANNELS, LISTENING, PLAYBOOK_VERSION } from "@/server/audience/playbook";
import { sendToMetaCapi } from "@/server/features/conversions";
import { exportAudience, recommendedAdConsent, recordAdConsent } from "@/server/audience/seeds";
import { getAdvice, getBrief, getResults, parseCsv, saveBrief, saveResults } from "@/server/audience/store";
import { suggestWording } from "@/server/audience/suggest";
import { isProtected } from "@/server/auth/session";
import { channelAccounts, contacts, db, events, leads, tenants } from "@/server/db";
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
  check("the campaign brief carries the area, stop rule and test code", copy.includes("US and Canada") && copy.includes("$90") && copy.includes(shirt.first.tests[0].id));
  const doc = readFileSync("docs/AUDIENCE_RESEARCH.md", "utf8");
  check("every rule cites a section that exists", [...Object.values(CHANNELS), LISTENING].every((c) => doc.includes(`### ${c.source} `)));
  check("the doc and the rules are the same version", doc.includes(`version ${PLAYBOOK_VERSION}`));

  console.log("\nSensitive targeting is refused");
  for (const [text, trait] of [
    ["People with diabetes", "health"], ["Muslim women", "religion"], ["Black men in Atlanta", "ethnicity"], ["gay couples", "sexuality"],
    ["people in debt", "finances"], ["teenagers who like skating", "under-18s"], ["girls 13-17", "under-18s"], ["16 year olds", "under-18s"],
  ]) check(`"${text}"`, sensitiveTrait(text) === trait, String(sensitiveTrait(text)));
  for (const text of ["People replacing black jeans", "Parents buying for their kids", "Women 25-40 who travel", "People tired of poor fit", "Buyers of size 10 to 14"]) {
    check(`"${text}" is allowed`, sensitiveTrait(text) === null, String(sensitiveTrait(text)));
  }
  const refused = readBrief({ ...CLOTHES, whoBuys: "Christian teenagers" });
  check("the brief form refuses it with a reason", !refused.ok && Boolean(refused.errors.whoBuys));
  check("housing, jobs and credit are flagged", cautionsFor("Apartments and homes for rent")[0]?.category === "housing" && cautionsFor("Recruitment for warehouses")[0]?.category === "jobs" && cautionsFor("Car loans")[0]?.category === "credit and finance");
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
    const advice = await getAdvice(one.id, brief(CLOTHES), shirt, await getResults(one.id), Date.parse("2027-01-01"));
    check("the advice reads the saved results", advice.rows.find((x) => x.arm === u)?.sales === 8, advice.status);
    check("zeros take an entry out", (await save([{ ...line, spend: "0", sales: "0" }])).ok && !(await getResults(one.id)).some((x) => x.arm === t));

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
