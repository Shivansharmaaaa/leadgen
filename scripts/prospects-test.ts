import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { asc, eq, inArray, like } from "drizzle-orm";
import { NextRequest } from "next/server";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { db, prospectOutcomes, prospectPlaces, prospects, prospectSignals } from "@/server/db";
import { middleware } from "@/middleware";
import { rocAuc } from "@/server/learning/train";
import { allowedPlays, contactRoute } from "@/server/marketing/contact";
import {
  foldOutcomes, labelOf, learn, learnPlays, lookalike, pickBatch, predict, recommendPlay, seeded, whatItLearned, WAIT_DAYS,
  type Candidate, type Example, type OutcomeEvent,
} from "@/server/marketing/learn";
import { PLAYS, type Play } from "@/server/marketing/plays";
import { freshSignal, readSignals, SIGNAL_KEYS, SIGNAL_KIND_KEYS, strength, TRADE_KEYS } from "@/server/marketing/signals";
import { csvRow, httpUrl, parseCsv, placesSource } from "@/server/marketing/sources";
import { addSignal, loadProspects, recordOutcome, saveFound } from "@/server/marketing/store";

/**
 * Finding customers: the store, the contact rules, and whether the learner
 * learns. The learning checks use made-up businesses with a known hidden rule.
 * They show the method works; they say nothing about real businesses.
 *
 *   npx tsx --env-file=.env scripts/prospects-test.ts
 */
for (const k of Object.keys(process.env)) if (k.startsWith("TWILIO_")) delete process.env[k];
delete process.env.SMTP_HOST;
// tsx compiles the page's JSX to React.createElement; Next does not need this.
(globalThis as { React?: typeof React }).React = React;
globalThis.fetch = (async () => { throw new Error("no network in this test"); }) as typeof fetch;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const RUN = `p${process.pid}`;
const HOST = `${RUN}.prospects-test.example`;
const CITY = `Testville ${RUN}`;
const PLACE = `${RUN}-place`;

async function clean() {
  const mine = (await db.select({ id: prospects.id }).from(prospects).where(eq(prospects.city, CITY))).map((r) => r.id);
  if (mine.length) {
    await db.delete(prospectOutcomes).where(inArray(prospectOutcomes.prospectId, mine));
    await db.delete(prospects).where(inArray(prospects.id, mine));
  }
  await db.delete(prospectPlaces).where(like(prospectPlaces.placeId, `${PLACE}%`));
}

const HEAD = "date,business,trade,city,country,website,public_email,public_phone,fit,pain,evidence,evidence_urls,contact_basis,status,draft,reply,next_action,why_now";
type Line = { name: string; site?: string; email?: string; phone?: string; fit?: number; pain?: number; evidence?: string; urls?: string; status?: string; basis?: string; why?: string };
const csv = (lines: Line[]) => [HEAD, ...lines.map((l) =>
  ["2027-01-01", l.name, "Plumbing", CITY, "US", l.site ?? "unknown", l.email ?? "unknown", l.phone ?? "unknown", l.fit ?? 3, l.pain ?? 2,
    l.evidence ?? "", l.urls ?? "", l.basis ?? "none yet", l.status ?? "researched", "Hi,\n\nTwo lines", "", "", l.why ?? ""]
    .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))].join("\n");
const load = (lines: Line[]) => saveFound(parseCsv(csv(lines)).map((r) => ({ kind: "researched" as const, row: csvRow(r) })), "csv");
const mine = async () => (await loadProspects()).all.filter((p) => p.row.city === CITY);

/* ── made-up businesses ─────────────────────────────────────────────────── */

type Fake = Candidate & { p: number };
/** The rule the learner has to find. The research scores are only weakly right about it. */
function fakes(n: number, rand: () => number, prefix: string): Fake[] {
  return Array.from({ length: n }, (_, i) => {
    const trade = TRADE_KEYS[Math.floor(rand() * TRADE_KEYS.length)];
    const truth = Object.fromEntries(SIGNAL_KEYS.filter((k) => k !== "ai_receptionist").map((k) => [k, rand() < 0.5]));
    const fit = Math.floor(rand() * 6), pain = Math.floor(rand() * 6);
    const z = -2 + (trade === "roofing" ? 1.3 : trade === "hvac" ? -0.8 : 0) + (truth.independent ? 0.8 : -0.8) +
      (truth.online_booking ? -0.9 : 0.9) + 0.1 * (fit + pain - 5);
    return {
      id: `${prefix}${i}`, name: `${prefix}${String(i).padStart(4, "0")}`, fit, pain, trades: [trade],
      // A quarter of what is true was never found out.
      signals: Object.fromEntries(Object.entries(truth).filter(() => rand() > 0.25)),
      p: 1 / (1 + Math.exp(-z)),
    };
  });
}
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = (xs: number[]) => `${(avg(xs) * 100).toFixed(1)}%`;

// Nobody is signed in here, and a password in .env would close the pages and routes these call.
delete process.env.ADMIN_PASSWORD;

async function main() {
  await clean();
  try {
    console.log("\nImport and dedupe");
    const lines: Line[] = [
      { name: 'Comma, "Quote" & Sons', site: `https://www.a.${HOST}/`, phone: "614-555-0101", fit: 5, pain: 4, evidence: "Family-owned. no live chat or instant online booking found" },
      { name: "Low Scores", site: `https://b.${HOST}/`, phone: "614-555-0102", fit: 1, pain: 0, evidence: "After-hours answering unknown" },
      { name: "Phone Only", phone: "(614) 555-0103", fit: 4, pain: 2 },
      { name: "Said Stop", site: `https://d.${HOST}/`, phone: "614-555-0104", fit: 5, pain: 5 },
      { name: "<script>alert(1)</script>", site: "javascript:alert(1)", phone: "614-555-0105", urls: `javascript:alert(2) | https://e.${HOST}/x`, fit: 2, pain: 2 },
      { name: "No Way To Identify" },
    ];
    const first = await load(lines);
    check("new businesses are added, one without a site or phone is skipped and named", first.added === 5 && first.skipped.length === 1 && first.skipped[0].startsWith("No Way"), JSON.stringify(first));
    const again = await load(lines);
    check("importing the same file again adds nothing", again.added === 0 && again.updated === 5 && (await mine()).length === 5);
    const same = await load([
      { name: "Comma Quote renamed", site: `http://a.${HOST}/contact`, fit: 5, pain: 4, evidence: "Family-owned" },
      { name: "Phone Only", site: `https://c.${HOST}/`, phone: "+1 614 555 0103", fit: 4, pain: 2 },
    ]);
    check("same domain, or same phone written differently, is the same business", same.added === 0 && same.updated === 2);
    await load(lines);
    let rows = await mine();
    const id = (name: string) => rows.find((p) => p.name.startsWith(name))!.id;
    check("quotes and commas survive", rows.some((p) => p.name === 'Comma, "Quote" & Sons'));
    const stored = await db.query.prospectSignals.findMany({ where: eq(prospectSignals.prospectId, id("Comma")) });
    check("signals keep their source and date", stored.length === 3 && stored.every((s) => s.source === "csv" && s.fetchedAt.toISOString().startsWith("2027-01-01")));
    let threw = false;
    try { parseCsv('a,b\n1,"cut off'); } catch { threw = true; }
    check("a cut-off file is refused, not half imported", threw);

    console.log("\nOutcomes");
    await recordOutcome(id("Said Stop"), "contacted", null, "test");
    await recordOutcome(id("Said Stop"), "do_not_contact", null, "test");
    await recordOutcome(id("Low"), "contacted", null, "test", PLAYS[0].id);
    await recordOutcome(id("Low"), "lost", "price", "test");
    await load(lines.map((l) => ({ ...l, status: "sent" })));
    rows = await mine();
    const state = (name: string) => rows.find((p) => p.name.startsWith(name))!.state;
    check("do_not_contact survives a re-import", state("Said Stop").status === "do_not_contact");
    check("so does an outcome the file is behind on", state("Low").status === "lost" && state("Low").reason === "price");
    check("the file can move an untouched one forward", state("Comma").status === "contacted");
    const logged = (await db.query.prospectOutcomes.findMany({ where: eq(prospectOutcomes.prospectId, id("Low")), orderBy: asc(prospectOutcomes.id) })).map((e) => e.kind);
    check("the log is appended to, not rewritten", logged.join() === "contacted,lost", logged.join());
    check("the approach used is kept with the result", state("Low").play === `${PLAYS[0].id}@${PLAYS[0].version}`, state("Low").play ?? "none");
    check("nothing can follow do_not_contact, not even undo", !(await recordOutcome(id("Said Stop"), "undo", null, "test")) && !(await recordOutcome(id("Said Stop"), "won", null, "test")));
    check("a mis-tap can be undone", (await recordOutcome(id("Comma"), "won", null, "test")) && (await recordOutcome(id("Comma"), "undo", null, "test")) &&
      (await mine()).find((p) => p.name.startsWith("Comma"))!.state.status === "contacted");
    check("made-up outcomes, reasons, plays and ids are refused", !(await recordOutcome(id("Comma"), "emailed", null, "test")) && !(await recordOutcome(id("Comma"), "won", null, "test", "no_such_play")) &&
      !(await recordOutcome(id("Comma"), "lost", "toString", "test")) && !(await recordOutcome("x' or 1=1", "won", null, "test")));
    await load([{ name: "Second Site", site: `https://d2.${HOST}/`, email: `hi@d.${HOST}` }, { name: "Same Inbox", site: `https://d3.${HOST}/`, email: `hi@d.${HOST}` }]);
    rows = await mine();
    await recordOutcome(id("Second Site"), "do_not_contact", null, "test");
    const after = await loadProspects();
    check("a second listing with a stopped business's email is blocked too", after.all.find((p) => p.id === id("Same Inbox"))!.blocked);
    await load([{ name: "Free", site: `https://f.${HOST}/` }]);
    const now2 = await loadProspects();
    const everyone = pickBatch(now2.open, now2.model, 10_000, seeded(1)).map((b) => b.candidate);
    check("do_not_contact is never picked and never learned from", everyone.some((p) => p.name === "Free") && !everyone.some((p) => p.blocked) &&
      !everyone.some((p) => [id("Said Stop"), id("Second Site"), id("Same Inbox")].includes(p.id)) && !now2.examples.some((e) => e.id === id("Said Stop")));

    console.log("\nSilence");
    const now = new Date("2027-03-01T00:00:00Z");
    const ago = (days: number) => new Date(now.getTime() - days * 86400_000);
    const ev = (kind: string, days: number, reason: string | null = null): OutcomeEvent => ({ kind, reason, createdAt: ago(days) });
    const label = (...log: OutcomeEvent[]) => labelOf(foldOutcomes(log), now);
    check("no reply yet teaches nothing", label(ev("contacted", WAIT_DAYS - 1)) === null);
    check("no reply after the wait is a no", label(ev("contacted", WAIT_DAYS)) === 0);
    check("a demo is a yes, even if lost later", label(ev("contacted", 40), ev("demo", 30), ev("lost", 2, "price")) === 1);
    check("'not now' teaches nothing", label(ev("contacted", 40), ev("lost", 30, "not_now")) === null);

    console.log("\nWhy-now signals");
    const iso = (days: number) => ago(days).toISOString().slice(0, 10);
    const url = "https://jobs.example/1";
    const hiring = (days: number) => freshSignal("hiring_front_desk", iso(days), url, "", now)!;
    check("today counts most, then it fades", strength(hiring(0), now) === 1 && strength(hiring(10), now) > strength(hiring(30), now) && strength(hiring(30), now) > 0);
    check("an expired one stops counting", strength(hiring(45), now) === 0 && strength(hiring(400), now) === 0);
    check("needs a known kind, a page and a real past date", [["rumour", iso(1), url], ["running_ads", iso(1), null], ["running_ads", iso(-3), url], ["running_ads", "2027-02-30", url], ["running_ads", "soon", url]]
      .every(([k, d, u]) => freshSignal(k!, d!, u, "", now) === null));
    const twin: Candidate = { id: "a", name: "a", fit: 3, pain: 2, trades: ["hvac"], signals: {} };
    const fresher = pickBatch([twin, { ...twin, id: "b", name: "b", fresh: { hiring_front_desk: 0.2 } }, { ...twin, id: "c", name: "c", fresh: { hiring_front_desk: 1 } }], learn([]), 3, seeded(1));
    check("of three equal businesses, the freshest signal goes first", fresher.map((b) => b.candidate.id).join("") === "cba");
    const utc = (days: number) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
    const withWhy = await load([{ name: "Free", site: `https://f.${HOST}/`, why: `hiring_front_desk ${utc(2)} ${url} Front desk job\nrunning_ads ${utc(60)} ${url}\nrumour ${utc(1)} ${url}` }]);
    rows = await mine();
    const free = () => rows.find((p) => p.name === "Free")!;
    check("the CSV can carry them, and a bad entry is named", free().why.map((w) => w.kind).join() === "hiring_front_desk" && free().why[0].note === "Front desk job" &&
      withWhy.skipped.length === 1 && withWhy.skipped[0].includes("rumour"), withWhy.skipped.join());
    check("an expired one from the file isn't used", free().fresh?.running_ads === undefined);
    await addSignal(id("Free"), freshSignal("no_online_booking", utc(1), url, "")!);
    await load([{ name: "Free", site: `https://f.${HOST}/` }]);
    rows = await mine();
    check("one entered by hand survives a re-import, one dropped from the file goes", free().why.map((w) => w.kind).join() === "no_online_booking");
    check("'no online booking' fills the gap in the research", free().signals.online_booking === false && free().signals.live_chat === undefined);

    console.log("\nBefore any outcome");
    const pool = fakes(60, seeded(5), "pool");
    const blank = learn([]);
    const prior = pickBatch(pool, blank, 60, seeded(1)).map((b) => b.candidate.fit! + b.candidate.pain!);
    check("the order follows the research scores", prior.every((s, i) => i === 0 || prior[i - 1] >= s), prior.slice(0, 12).join(" "));
    check("it says it is still learning", !blank.ready);

    console.log("\nUnknown is not no");
    const base: Candidate = { id: "u", name: "u", fit: 3, pain: 2, trades: ["hvac"], signals: {} };
    const ex: Example[] = Array.from({ length: 60 }, (_, i) => ({ ...base, id: `e${i}`, signals: { live_chat: i % 2 === 0 }, label: i % 4 === 1 ? 1 : 0, won: false }));
    const m = learn(ex);
    const [yes, none, not] = [{ live_chat: true }, {}, { live_chat: false }].map((signals) => predict(m, { ...base, signals }).p);
    check("a business we know nothing about scores between yes and no", yes < none && none < not, [yes, none, not].map((p) => p.toFixed(3)).join(" < "));
    check("a page that doesn't say leaves the signal out", Object.keys(readSignals("Mon-Fri 8-5. After-hours answering unknown. may not be independent; chat and after-hours not checked")).length === 0);
    check("conflicting evidence is unknown", readSignals("After hours, leave a message. 24/7 emergency service").after_hours === undefined);
    check("found and not-found are read apart", readSignals("Podium widget in source").live_chat === true && readSignals("no live chat or instant online booking found").live_chat === false);

    console.log("\nDoes it learn whom to choose? (made-up businesses with a hidden rule, 12 seeds)");
    const got = { learned: [] as number[], prior: [] as number[], random: [] as number[], everyone: [] as number[], lastBatch: [] as number[], lastByScores: [] as number[], lastPool: [] as number[], auc: [] as number[], priorAuc: [] as number[] };
    let exploring = 0, picked = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const rand = seeded(seed);
      let left = fakes(500, rand, "train");
      const held = fakes(300, rand, "held");
      const seen: Example[] = [];
      for (let round = 0; round < 10; round++) {
        const batch = pickBatch(left, learn(seen), 20, rand);
        if (round > 0) { exploring += batch.filter((b) => b.exploring).length; picked += batch.length; }
        const chosen = batch.map((b) => b.candidate);
        // Compared within one round: the pool gets poorer as the best are taken, so rounds can't be compared with each other.
        if (round === 9) {
          got.lastBatch.push(avg(chosen.map((c) => c.p)));
          got.lastByScores.push(avg(pickBatch(left, blank, 20, rand).map((b) => b.candidate.p)));
          got.lastPool.push(avg(left.map((c) => c.p)));
        }
        for (const c of chosen) {
          const y = rand() < c.p ? 1 : 0;
          seen.push({ ...c, label: y, won: y === 1 && rand() < 0.5 });
        }
        left = left.filter((c) => !chosen.includes(c));
      }
      const model = learn(seen);
      const rate = (by: typeof model) => avg(pickBatch(held, by, 30, rand).map((b) => b.candidate.p));
      got.learned.push(rate(model));
      got.prior.push(rate(blank));
      got.random.push(avg(held.map((c) => ({ c, r: rand() })).sort((a, b) => a.r - b.r).slice(0, 30).map((x) => x.c.p)));
      got.everyone.push(avg(held.map((c) => c.p)));
      const truth = held.map((c) => (rand() < c.p ? 1 : 0));
      got.auc.push(rocAuc(held.map((c) => predict(model, c).p), truth) ?? 0.5);
      got.priorAuc.push(rocAuc(held.map((c) => predict(blank, c).p), truth) ?? 0.5);
    }
    check("on held-out businesses it beats the research scores", avg(got.learned) > avg(got.prior) * 1.2, `${pct(got.learned)} would say yes vs ${pct(got.prior)}`);
    check("and beats picking at random", avg(got.learned) > avg(got.random) * 1.2, `${pct(got.learned)} vs ${pct(got.random)} (everyone: ${pct(got.everyone)})`);
    const wins = got.learned.filter((v, i) => v > got.prior[i] && v > got.random[i]).length;
    check("in most runs, not only on average", wins >= 9, `${wins} of 12`);
    check("the tenth batch beats what the scores, or chance, would pick from the same pool", avg(got.lastBatch) > avg(got.lastByScores) && avg(got.lastBatch) > avg(got.lastPool),
      `${pct(got.lastBatch)} vs ${pct(got.lastByScores)} and ${pct(got.lastPool)}`);
    check("it ranks held-out businesses better", avg(got.auc) > avg(got.priorAuc), `AUC ${avg(got.priorAuc).toFixed(2)} to ${avg(got.auc).toFixed(2)}`);
    check("part of each batch explores, but not all of it", exploring / picked > 0.05 && exploring / picked < 0.9, `${Math.round((exploring / picked) * 100)}% of picks`);

    console.log("\nDoes it learn which approach to use? (made-up results, 12 seeds)");
    const abc: Play[] = ["a", "b", "c"].map((p) => ({ id: p, version: 1, name: p, fits: { countries: ["US"] }, channel: "email", steps: [], draft: () => "", lawful: { US: "" }, source: "" }));
    const bestFor = { hvac: "a", roofing: "b", plumbing: "c" } as const;
    const trades = Object.keys(bestFor) as (keyof typeof bestFor)[];
    const business = (trade: keyof typeof bestFor, i: number): Candidate => ({ ...base, id: `${trade}${i}`, trades: [trade] });
    const early: number[] = [], late: number[] = [];
    let found = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const rand = seeded(seed * 101), seen: Example[] = [];
      for (let round = 0; round < 20; round++) {
        const model = learn(seen), plays = learnPlays(seen, model, ["a", "b", "c"]);
        const sent = Array.from({ length: 30 }, (_, i) => {
          const trade = trades[i % 3], c = business(trade, round * 30 + i);
          const play = recommendPlay(c, abc, [], plays, rand)!.play.id, right = play === bestFor[trade];
          if (round === 0) early.push(right ? 1 : 0);
          if (round === 19) late.push(right ? 1 : 0);
          return { ...c, label: rand() < (right ? 0.3 : 0.08) ? 1 : 0, won: false, play: `${play}@1` } as Example;
        });
        seen.push(...sent);
      }
      const plays = learnPlays(seen, learn(seen), ["a", "b", "c"]);
      for (const trade of trades) {
        // Many draws, so this reads what it believes and not one roll of the dice.
        const votes = Array.from({ length: 50 }, () => recommendPlay(business(trade, 0), abc, [], plays, rand)!.play.id);
        if (votes.filter((v) => v === bestFor[trade]).length > 25) found++;
      }
    }
    check("it finds the best approach for each trade", found >= 32, `${found} of 36 trade and seed pairs`);
    check("and uses it more as results come in", avg(late) > avg(early) + 0.25, `${pct(early)} right at first, ${pct(late)} after 20 rounds`);
    const fresh = recommendPlay(base, abc, [], learnPlays([], blank, ["a", "b", "c"]), seeded(1))!;
    check("with no results it says it is still learning", fresh.learning && /Still learning/.test(fresh.reason) && fresh.play.id === "a", fresh.reason);

    const one = learnPlays([{ ...base, label: 0, won: false, play: "a@1" }], blank, ["a", "b", "c"]);
    const matchC = abc.map((p) => (p.id === "c" ? { ...p, fits: { ...p.fits, signals: ["running_ads"] } } : p));
    const draws = Array.from({ length: 200 }, (_, i) => recommendPlay(base, matchC, ["running_ads"], one, seeded(i))!.play.id);
    check("one early result doesn't scatter the suggestions", draws.filter((d) => d === "c").length > 100, `${draws.filter((d) => d === "c").length} of 200 still fit the signal`);

    console.log("\nExplaining and lookalikes");
    check("the same seed gives the same batch", JSON.stringify(pickBatch(pool, m, 10, seeded(3))) === JSON.stringify(pickBatch(pool, m, 10, seeded(3))));
    check("a reason names the signal that moved it", pickBatch([{ ...base, signals: { live_chat: false } }], m, 1, seeded(1))[0].reasons.some((r) => r.startsWith("No website chat found: raises")));
    check("and the panel says which way it points", whatItLearned(ex, m).find((l) => l.label === "No website chat found")?.effect === "helps");
    check("with few results nothing is called clear", whatItLearned(ex.slice(0, 8), learn(ex.slice(0, 8))).every((l) => l.effect === "unclear"));
    const won: Candidate = { ...base, id: "w", signals: { independent: true, online_booking: false } };
    check("a twin of a won customer scores 1, an opposite scores lower, too little known is null",
      lookalike({ ...won, id: "t" }, [won]) === 1 && lookalike({ ...won, id: "o", signals: { independent: false, online_booking: true } }, [won])! < 0.5 && lookalike(base, [won]) === null);

    console.log("\nWho may be contacted, and how");
    const who = (country: string, lawfulBasis: string | null, publicEmail: string | null = "a@b.example") => ({ country, lawfulBasis, publicEmail, phone: "+16145550101", trade: "HVAC" });
    const route = (...a: Parameters<typeof who>) => contactRoute(who(...a)).channel;
    check("no basis recorded → don't contact, anywhere", ["US", "GB", "CA", "FR"].every((c) => route(c, null) === null));
    check("US email needs CAN-SPAM recorded and an address", route("US", "US B2B email under CAN-SPAM") === "email" && route("US", "US B2B email under CAN-SPAM", null) === null);
    check("a contact form with a no-solicitation notice is off limits", route("US", "contact form on site; no no-solicitation notice seen") === "contact form" &&
      route("US", "contact form on site; has a no-solicitation notice") === null);
    check("UK: incorporated only, never sole traders", route("GB", "Acme Ltd, Companies House checked") === "email" && route("GB", "sole trader") === null && route("GB", "address published") === null);
    const CA_OK = "address published, no \"no unsolicited email\" notice, relevant to their role";
    check("Canada: all three or nothing", route("CA", CA_OK) === "email" && route("CA", "address published, relevant to role") === null);
    check("an unlisted country, or an unclear basis → don't contact", route("FR", "human phone call") === null && route("US", "seems fine") === null);

    console.log("\nApproaches stay inside those rules");
    const channels = (...a: Parameters<typeof who>) => allowedPlays(who(...a), [...SIGNAL_KIND_KEYS]).map((p) => p.channel);
    const direct = ["email", "video", "human_call", "in_person"];
    check("with no lawful route, nothing that goes to the business is suggested", ["US", "GB", "CA"].every((c) => !channels(c, null).some((ch) => direct.includes(ch))));
    check("UK sole trader and Canada without evidence: no email", ![...channels("GB", "sole trader"), ...channels("CA", "address published")].includes("email"));
    check("UK Ltd and Canada with evidence: email is offered", channels("GB", "Acme Ltd").includes("email") && channels("CA", CA_OK).includes("email"));
    check("an email basis doesn't open a phone call, or the other way round", !channels("US", "US B2B email under CAN-SPAM").includes("human_call") && !channels("US", "Human phone call only").includes("email"));
    check("an unlisted country gets none", channels("FR", "Acme Ltd").length === 0);
    const BAD = /\bsms\b|text message|whatsapp|robocall|auto-?dial|pretend|mystery shop|pos(?:e|ing) as|as a customer|my (?:furnace|boiler|pipe|heating|ac) (?:is|has|broke)|burst|no heat|gas smell|emergency/i;
    const bad = PLAYS.flatMap((p) => [p.name, ...p.steps, p.draft({ business: "Acme", city: "Leeds", signal: { kind: "running_ads", text: "Running ads" } })].filter((t) => BAD.test(t)).map((t) => `${p.id}: ${BAD.exec(t)![0]}`));
    check("none suggests cold texts, posing as a customer or a fake emergency", bad.length === 0, bad.join("; "));
    check("calls are made by a person, never the AI", PLAYS.filter((p) => p.channel === "human_call").every((p) => Object.values(p.lawful).every((l) => /never an AI voice/.test(l))));

    console.log("\nGoogle Places (mocked)");
    delete process.env.GOOGLE_PLACES_API_KEY;
    check("off without a key", !placesSource.ready() && await placesSource.find("x").then(() => false, () => true));
    process.env.GOOGLE_PLACES_API_KEY = "test-key-not-real";
    let sent: { url: string; init: RequestInit } | undefined;
    globalThis.fetch = (async (to: string, init: RequestInit) => {
      sent = { url: to, init };
      return Response.json({ places: [{ id: `${PLACE}-1`, displayName: { text: "Google Name" }, websiteUri: "https://g.example/" }] });
    }) as typeof fetch;
    const hits = await placesSource.find("plumbers in Testville");
    const headers = sent!.init.headers as Record<string, string>;
    check("the request has the documented shape", sent!.url === "https://places.googleapis.com/v1/places:searchText" && sent!.init.method === "POST" &&
      JSON.parse(String(sent!.init.body)).textQuery === "plumbers in Testville" && /^places\.id,\S+$/.test(headers["X-Goog-FieldMask"]));
    check("the key is in a header, never the address", headers["X-Goog-Api-Key"] === "test-key-not-real" && !sent!.url.includes("key"));
    await saveFound(hits, "google_places");
    const kept = await db.query.prospectPlaces.findMany({ where: like(prospectPlaces.placeId, `${PLACE}%`) });
    check("only the place ID is stored", kept.length === 1 && Object.keys(kept[0]).sort().join() === "foundAt,placeId" &&
      !(await db.query.prospects.findFirst({ where: eq(prospects.name, "Google Name") })));
    globalThis.fetch = (async () => new Response("denied for test-key-not-real", { status: 403 })) as typeof fetch;
    const error = await placesSource.find("x").then(() => "", (e) => String(e));
    check("a refusal doesn't repeat the key", error.includes("403") && !error.includes("test-key-not-real"), error);
    delete process.env.GOOGLE_PLACES_API_KEY;

    console.log("\nThe page");
    // tsx can't read CSS; Next does.
    registerHooks({ load: (url, ctx, nextLoad) => url.split("?")[0].endsWith(".css")
      ? { format: "module", source: "export default new Proxy({}, { get: (_, k) => String(k) })", shortCircuit: true } : nextLoad(url, ctx) });
    const { default: Page } = await import("@/app/prospects/page");
    const render = async (q: Record<string, string>) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ city: CITY, ...q }) }));
    // The file marked these as sent, so look at them under "Contacted".
    const html = await render({ status: "contacted" });
    check("imported text is shown as text", html.includes("&lt;script&gt;alert(1)&lt;/script&gt;") && !html.includes("<script>alert(1)"));
    check("only http(s) links", httpUrl("javascript:alert(1)") === null && !/href="javascript:/i.test(html) && html.includes(`href="https://e.${HOST}/x"`));
    const stoppedHtml = await render({ status: "do_not_contact" });
    check("a stopped business has no outcome buttons and no contact details", stoppedHtml.includes("Said Stop") && !stoppedHtml.includes('name="kind"') && !stoppedHtml.includes("Phone:"));
    await load([{ name: "Ready Co", site: `https://g.${HOST}/`, email: `office@g.${HOST}`, basis: "US B2B email under CAN-SPAM", why: `hiring_front_desk ${utc(2)} ${url}` }]);
    const next = await render({});
    check("the default view leaves stopped businesses out", next.includes("Ready Co") && !next.includes("Said Stop"));
    check("it shows the signal, the approach, a draft and a copy button", ["Why now:", "Hiring for the front desk", "Cover the phones while they hire", "Copy draft", "Still learning"].every((t) => next.includes(t)) && /<textarea[^>]*>\s*\S/.test(next));
    check("the draft is not part of the form that gets saved", !/<textarea[^>]*\sname=/.test(next));

    console.log("\nSign-in and no sending");
    const env = process.env as Record<string, string | undefined>;
    env.ADMIN_PASSWORD = "hunter22";
    const gate = await middleware(new NextRequest("http://app.local/prospects?city=x"));
    check("/prospects without a session → sign-in page", gate.status === 307 && Boolean(gate.headers.get("location")?.includes("/login")));
    check("and the middleware runs there", readFileSync("src/middleware.ts", "utf8").includes('"/prospects/:path*"'));
    const { saveOutcome, saveSignal } = await import("@/app/prospects/actions");
    const form = new FormData();
    for (const [k, v] of [["id", id("Free")], ["kind", "won"], ["signal", "running_ads"], ["date", utc(1)], ["url", url]]) form.set(k, v);
    const refused = await saveOutcome(form).then(() => false, () => true) && await saveSignal(undefined, form).then(() => false, () => true);
    rows = await mine();
    check("the actions refuse without the owner", refused && free().state.status === "new" && !free().why.some((w) => w.kind === "running_ads"));
    const reached = importsFrom([...files("src/server/marketing"), ...files("src/app/prospects"), ...files("src/app/admin/outreach"), resolve("scripts/prospects-import.ts"), resolve("scripts/prospects-research.ts")]);
    const senders = [...reached].filter((f) => /twilio|nodemailer|@anthropic|channels\/|core\/deliver|server\/agent\/|campaigns|reminders|jobs\//.test(f));
    check("nothing that can send is imported, directly or through another file", reached.size > 12 && senders.length === 0, senders.join(", ") || `${reached.size} modules checked`);
  } finally {
    await clean();
  }
  check("the test left nothing behind", (await mine()).length === 0);

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => resolve(dir, f));

/** Every module reachable through imports. Packages are listed by name. */
function importsFrom(entries: string[]): Set<string> {
  const seen = new Set<string>(), queue = [...entries];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) continue;
    for (const [, spec] of readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const path = spec.startsWith("@/") ? resolve("src", spec.slice(2)) : spec.startsWith(".") ? join(dirname(file), spec) : null;
      queue.push(path ? [`${path}.ts`, `${path}.tsx`, join(path, "index.ts")].find(existsSync) ?? path : spec);
    }
  }
  return seen;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
