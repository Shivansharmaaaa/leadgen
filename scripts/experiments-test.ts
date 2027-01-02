import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, messageVariants, prospectCohorts, prospectOutcomes, prospects } from "@/server/db";
import {
  addVariant, approve, difference, enrol, ENOUGH_EACH, HOLDOUT, leftAlone, lift, pickArm, problems, propose, retire, tests, WINDOW_DAYS, withPart, type Loaded, type Part,
} from "@/server/marketing/experiments";
import { seeded } from "@/server/marketing/learn";
import { PLAYS } from "@/server/marketing/plays";
import { recordOutcome } from "@/server/marketing/store";

/** Comparing wordings, and the group left alone. Invented businesses; nothing sent. Run: npm run experiments:test */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
}
const DAY = 86400_000, NOW = new Date("2027-06-01T12:00:00Z"), ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const PLAY = "private_demo", play = PLAYS.find((p) => p.id === PLAY)!, TAG = `${PLAY}@${play.version}`;
const draft = play.draft({ business: "Acme" });

/** Records built by hand, so the numbers are known. */
function made() {
  const d: Loaded = { cohorts: [], variants: [], logs: new Map() };
  let n = 0;
  const event = (prospectId: string, kind: string, at: Date, tag: string | null = null) =>
    d.logs.set(prospectId, [...(d.logs.get(prospectId) ?? []), { id: ++n, prospectId, kind, reason: null, play: tag, source: "test", createdAt: at }]);
  const add = (o: { cohort?: string; variantId?: number | null; days?: number; written?: boolean; yesAfter?: number; segment?: string }) => {
    const id = randomUUID(), at = ago(o.days ?? 60), cohort = o.cohort ?? "outreach", out = cohort === "outreach";
    d.cohorts.push({ prospectId: id, cohort, segment: o.segment ?? "plumbing", play: out ? TAG : null, part: out ? "subject" : null, variantId: o.variantId ?? null, assignedAt: at });
    if (out && o.written !== false) event(id, "contacted", at, TAG);
    if (o.yesAfter !== undefined) event(id, "demo", new Date(at.getTime() + o.yesAfter * DAY));
    return id;
  };
  const many = (count: number, yes: number, o: Parameters<typeof add>[0]) => { for (let i = 0; i < count; i++) add({ ...o, yesAfter: i < yes ? 5 : undefined }); };
  const variant = (id: number, status = "live") => d.variants.push({ id, play: PLAY, part: "subject", text: `Wording ${id}`, answers: null, trade: null, by: "person", status, approvedAt: ago(90), createdAt: ago(90) });
  return { d, add, many, variant, event };
}

async function main() {
  console.log("\nSwapping one part");
  const swapped = Object.fromEntries((["subject", "opening", "offer", "ask"] as Part[]).map((p) => [p, withPart(draft, p, "NEW {business}", "A & $& Co")]));
  check("each part lands in its own place, and only there", Object.values(swapped).every((s) => s!.split("\n\n").filter((b, i) => b !== draft.split("\n\n")[i]).length === 1) && new Set(Object.values(swapped)).size === 4);
  check("the name is filled in as written", swapped.subject!.startsWith("Subject: NEW A & $& Co\n\n"));
  check("sender, address and opt-out always stay", Object.values(swapped).every((s) => s!.endsWith(draft.split("\n\n").at(-1)!)) && draft.includes('Reply "no"'));
  const email = PLAYS.filter((p) => p.channel === "email");
  check("every email approach can be tested", email.length > 2 && email.every((p) => withPart(p.draft({ business: "Acme" }), "ask", "NEW") !== null));
  check("a call script can't", PLAYS.filter((p) => p.channel !== "email").every((p) => problems(p.id, "ask", "Could I show you?").length > 0));

  console.log("\nWording nobody may approve");
  for (const [part, text] of [
    ["subject", "Re: our call"], ["subject", "Only $49 a month"], ["subject", "Last chance for {business}"], ["ask", "As we discussed, shall I send it?"], ["offer", "We guarantee you'll get more work."],
    ["offer", "Businesses see 30% more bookings."], ["offer", "Hundreds of businesses use it."], ["offer", "Our customers love it."], ["offer", "You'll never miss a call."], ["ask", "See www.example.com"],
    ["opening", "I'm a customer of yours and couldn't get through."], ["opening", "I answer phones for local businesses."], ["ask", "Hi [NAME], shall I send it?"], ["ask", "x".repeat(200)], ["ask", " "], ["subject", "A short demo made for {business}"],
    ["offer", "Callers can't tell. Nobody will know."], ["ask", "ANSWER TODAY!!"],
  ] as [Part, string][]) check(`refused: ${text.slice(0, 50)}`, problems(PLAY, part, text).length > 0);
  for (const [part, text] of [
    ["subject", "Who answers when {business} is busy?"], ["opening", "I built Leadgen, an AI front desk. It says it's an AI, and passes the caller to your team when they ask for a person."],
    ["offer", "I made a short recording of it handing a caller over to a person."], ["ask", "Shall I send the recording?"], ["ask", "Could I show you in 10 minutes this week?"],
  ] as [Part, string][]) check(`allowed: ${text.slice(0, 50)}`, problems(PLAY, part, text).length === 0, problems(PLAY, part, text).join(" "));

  console.log("\nChoosing");
  const rand = seeded(7), none = { n: 0, yes: 0 };
  const share = (arms: Parameters<typeof pickArm>[0], of: number, n = 4000) => Array.from({ length: n }, () => pickArm(arms, rand)).filter((i) => i === of).length / n;
  const fresh = share([{ here: none, elsewhere: none }, { here: none, elsewhere: none }], 0);
  check("nothing known: both get a fair turn", fresh > 0.45 && fresh < 0.55, String(fresh));
  const known = share([{ here: { n: 100, yes: 4 }, elsewhere: none }, { here: { n: 100, yes: 15 }, elsewhere: none }], 1);
  check("clearly better: used most, the other still gets a turn", known > 0.9 && known < 1, String(known));
  const lean = share([{ here: none, elsewhere: { n: 200, yes: 8 } }, { here: none, elsewhere: { n: 200, yes: 30 } }], 1);
  check("a new trade starts from what worked elsewhere", lean > 0.75, String(lean));
  const own = share([{ here: { n: 150, yes: 24 }, elsewhere: { n: 200, yes: 8 } }, { here: { n: 150, yes: 3 }, elsewhere: { n: 200, yes: 30 } }], 0);
  check("… and its own results win over that", own > 0.9, String(own));
  // The whole loop: three wordings with true rates of 4, 6 and 14 in 100.
  const truth = [0.04, 0.06, 0.14], got = truth.map(() => ({ here: { n: 0, yes: 0 }, elsewhere: none }));
  for (let i = 0; i < 1500; i++) { const a = pickArm(got, rand); got[a].here.n++; if (rand() < truth[a]) got[a].here.yes++; }
  check("over 1,500 businesses most get the best wording", got[2].here.n > 1000, got.map((g) => g.here.n).join("/"));

  console.log("\nThe range");
  const r = difference({ n: 48, yes: 12 }, { n: 32, yes: 2 });
  check("a difference and its range", Math.abs(r.by - 0.1875) < 1e-9 && r.low > 0 && r.low < 0.06 && r.high > 0.3, JSON.stringify(r));
  check("no yes at all in a tiny group proves nothing", difference({ n: 20, yes: 5 }, { n: 3, yes: 0 }).low < 0);
  let wrong = 0;
  for (let i = 0; i < 2000; i++) { const t = (n: number) => ({ n, yes: Array.from({ length: n }, rand).filter((x) => x < 0.05).length }); const x = difference(t(300), t(33)); if (x.low > 0 || x.high < 0) wrong++; }
  check("when writing makes no difference, it says so about 19 times in 20", wrong / 2000 < 0.065, String(wrong / 2000));

  console.log("\nWhat is counted");
  {
    const { d, add, event, variant } = made();
    variant(1);
    add({ variantId: 1, days: WINDOW_DAYS + 1, yesAfter: 5 });
    add({ variantId: 1, days: WINDOW_DAYS - 1, yesAfter: 5 });
    add({ variantId: 1, days: 60, yesAfter: WINDOW_DAYS + 3 });
    add({ variantId: 1, days: 60, written: false });
    const undone = add({ variantId: 1, days: 60, yesAfter: 5 }); event(undone, "undo", ago(50));
    const stop = add({ variantId: 1, days: 60 }); event(stop, "do_not_contact", ago(58));
    const replied = add({ variantId: 1, days: 60 }); event(replied, "replied", ago(58));
    const a = tests(d, NOW)[0].arms.find((x) => x.id === 1)!;
    check("only those written to, with their time over; a late, undone or stopped one is a no", a.n === 5 && a.yes === 1 && a.waiting === 2, JSON.stringify(a));
    const l = lift(d, NOW);
    check("for outreach as a whole, one never written to still counts", l.outreach.n === 6 && l.outreach.yes === 1 && l.notWritten === 1 && l.waiting === 1, JSON.stringify(l));
  }
  {
    const { d, many, variant } = made();
    variant(1); many(20, 1, {}); many(20, 9, { variantId: 1 });
    check("too few: no winner, however good it looks", tests(d, NOW)[0].best === undefined && /Too early/.test(tests(d, NOW)[0].says));
    many(80, 3, {}); many(80, 14, { variantId: 1 });
    const t = tests(d, NOW)[0];
    check("enough, and clearly ahead: named", t.best === 1 && t.says === '"Wording 1" is ahead: 23 of 100 agreed to a demo.', t.says);
    check("the same report twice", JSON.stringify(tests(d, NOW)) === JSON.stringify(tests(d, NOW)));
  }
  {
    const { d, many, variant } = made();
    variant(1); many(100, 6, {}); many(100, 8, { variantId: 1 });
    check("close: no clear winner", tests(d, NOW)[0].best === undefined && tests(d, NOW)[0].says === "No clear winner yet.");
  }
  {
    const { d, many, add, event } = made();
    many(270, 27, {}); many(20, 0, { cohort: "holdout" });
    check("left-alone group too small: too early", !lift(d, NOW).proven && /^Too early/.test(lift(d, NOW).says));
    many(40, 0, { cohort: "holdout" });
    check("enough on both sides: proven", lift(d, NOW).proven && lift(d, NOW).says.startsWith("Outreach brings demos: 27 of 270"), lift(d, NOW).says);
    many(60, 6, { cohort: "holdout" });
    check("the left-alone do nearly as well: not proven", !lift(d, NOW).proven && lift(d, NOW).says.startsWith("Not proven"), lift(d, NOW).says);
    const h = add({ cohort: "holdout" }); event(h, "contacted", ago(50));
    check("writing to one left alone is reported", lift(d, NOW).broken === 1);
  }
  check("nothing on record: too early, and no error", /^Too early/.test(lift({ cohorts: [], variants: [], logs: new Map() }, NOW).says) && tests({ cohorts: [], variants: [], logs: new Map() }, NOW).length === 0);

  const ids: string[] = [], words: number[] = [];
  const add = async (o: Partial<typeof prospects.$inferInsert> = {}) => {
    const [p] = await db.insert(prospects).values({ name: `Experiment test ${ids.length}`, trade: "Plumbing", country: "US", domain: `${randomUUID()}.example`, lawfulBasis: "test", ...o }).returning();
    ids.push(p.id); return p.id;
  };
  const word = async (part: Part, text: string) => { const v = await addVariant({ play: PLAY, part, text }); if ("id" in v) { words.push(v.id); return v.id; } throw new Error(v.problems.join(" ")); };
  try {
    console.log("\nA person approves");
    const tag = randomUUID().slice(0, 6);
    const a = await word("subject", `Who answers at {business}? ${tag}`), b = await word("ask", `Shall I send it over? ${tag}`);
    check("the same wording isn't kept twice", "problems" in (await addVariant({ play: PLAY, part: "subject", text: `Who answers at {business}? ${tag}` })));
    const first = await add();
    const before = (await enrol([first], PLAY, { rand: () => 0.5 })).given[0];
    check("a draft isn't used before that", before.variantId === null && before.draft === play.draft({ business: "Experiment test 0" }));
    check("approved", (await approve(a)).length === 0 && (await approve(a)).length > 0);
    check("one part at a time", (await approve(b)).join() === "Subject line is being tested for this approach. Finish that first.");
    let asked = "";
    const idea = await propose({ play: PLAY, part: "subject", reason: "distrusts_ai", trade: "Plumbing", idea: "Open with the handover." }, async (i) => { asked = i; return `Subject: "A person is one question away ${tag}"`; });
    if ("id" in idea) words.push(idea.id);
    const kept = "id" in idea ? await db.query.messageVariants.findFirst({ where: eq(messageVariants.id, idea.id) }) : undefined;
    check("a model's wording waits for a person", kept?.status === "draft" && kept.by === "model" && kept.text === `A person is one question away ${tag}` && /my customers|Doesn't want|want/i.test(asked), JSON.stringify(idea));
    check("… and is turned away when it makes something up", "problems" in (await propose({ play: PLAY, part: "subject", reason: "price", trade: "Plumbing", idea: "x" }, async () => "Save 40% today only")));

    console.log("\nWho gets what");
    const bare = await add({ lawfulBasis: null }), uk = await add({ country: "AU" }), twinA = await add({ phone: "+12025550147" }), twinB = await add({ phone: "+12025550147" }), stopped = await add(), old = await add();
    await recordOutcome(stopped, "do_not_contact", null, "test"); await recordOutcome(old, "contacted", null, "test", PLAY);
    const e = await enrol([bare, uk, twinA, twinB, stopped, old, first, "nobody"], PLAY, { rand: () => 0.5 });
    const why = (id: string) => e.skipped.find((s) => s.id === id)?.why ?? "";
    check("left out: no lawful reason, wrong country, said stop, written to before, in already, unknown", /lawful/.test(why(bare)) && /country/.test(why(uk)) && /stop/.test(why(stopped)) && /before/.test(why(old)) && /already/.test(why(first)) && /isn't in the list/.test(why("nobody")), JSON.stringify(e.skipped));
    check("one owner under two entries is in once", e.given.map((g) => g.prospectId).join() === twinA && /same phone/i.test(why(twinB)));

    const crowd: string[] = [];
    for (let i = 0; i < 200; i++) crowd.push(await add({ name: `Crowd ${i}` }));
    const g = (await enrol(crowd, PLAY, { rand: seeded(3) })).given, held = g.filter((x) => x.cohort === "holdout");
    check("about one in ten is left alone, with nothing to send", g.length === 200 && held.length > 8 && held.length < 34 && held.every((x) => x.draft === null && x.variantId === null), String(held.length));
    const used = g.filter((x) => x.cohort === "outreach");
    check("both wordings are tried, each with its own draft", used.some((x) => x.variantId === a && x.draft!.startsWith("Subject: Who answers at Crowd")) && used.some((x) => x.variantId === null && x.draft!.startsWith("Subject: A short demo made for Crowd")));
    const alone = await leftAlone();
    check("the left-alone list is exactly those", held.every((x) => alone.has(x.prospectId)) && used.every((x) => !alone.has(x.prospectId)));
    const again = await enrol(crowd, PLAY, { rand: () => 0.001 });
    const rows = await db.query.prospectCohorts.findMany({ where: inArray(prospectCohorts.prospectId, crowd) });
    check("asking again changes nobody's group", again.given.length === 0 && rows.filter((x) => x.cohort === "holdout").length === held.length);
    const pair = [await add(), await add()];
    const twice = await Promise.all([enrol(pair, PLAY, { rand: () => 0.5 }), enrol(pair, PLAY, { rand: () => 0.5 })]);
    check("two at once: each business once", twice[0].given.length + twice[1].given.length === 2);
    await retire(a);
    const last = (await enrol([await add()], PLAY, { rand: () => 0.99 })).given[0];
    check("a retired wording is no longer used", last.variantId === null && (await approve(b)).length === 0);
  } finally {
    if (ids.length) {
      await db.delete(prospectCohorts).where(inArray(prospectCohorts.prospectId, ids));
      await db.delete(prospectOutcomes).where(inArray(prospectOutcomes.prospectId, ids));
      await db.delete(prospects).where(inArray(prospects.id, ids));
    }
    if (words.length) await db.delete(messageVariants).where(inArray(messageVariants.id, words));
  }
  check("constants as the plan says", HOLDOUT === 0.1 && ENOUGH_EACH >= 30);
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
