import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { db, prospectOutcomes, prospectReplies, prospects } from "@/server/db";
import { foldOutcomes } from "@/server/marketing/learn";
import { correctReply, dueAgain, FEW, keepAnswer, keepReply, loadHeard, objections, whyWeLost, type Heard } from "@/server/marketing/objections";
import { recordOutcome } from "@/server/marketing/store";

/** What a reply does to a prospect, and what is learned from all of them. Invented businesses; nothing sent. Run: npm run objections:test */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
}

async function main() {
  const ids: string[] = [];
  const add = async (trade = "Plumbing") => {
    const [p] = await db.insert(prospects).values({ name: `Objection test ${ids.length}`, trade, country: "US", domain: `${randomUUID()}.example` }).returning();
    ids.push(p.id); await recordOutcome(p.id, "contacted", null, "test", "hiring_front_desk");
    return p.id;
  };
  const state = async (id: string) => foldOutcomes(await db.query.prospectOutcomes.findMany({ where: eq(prospectOutcomes.prospectId, id), orderBy: asc(prospectOutcomes.id) }));
  const next = async (id: string) => (await db.query.prospects.findFirst({ where: eq(prospects.id, id) }))!.nextAction;
  const at = (day: string) => new Date(`2027-01-${day}T12:00:00Z`);
  try {
    console.log("\nA reply moves the prospect");
    const keen = await add();
    const r = await keepReply({ prospectId: keen, text: "How much is it?\n\nOn Mon, Jan 4, 2027, Sam <sam@example.com> wrote:\n> Reply \"no\" and I won't write again.", messageId: `<${keen}@example.com>` });
    check("a question: waiting for an answer", (await state(keen)).status === "replied" && (await next(keen)) === "Answer them yourself today.");
    check("kept without the quoted email, with the approach it answers", r?.text === "How much is it?" && Boolean(r.play?.startsWith("hiring_front_desk@")), JSON.stringify(r));
    check("the same mail twice is kept once", (await keepReply({ prospectId: keen, text: "How much is it?", messageId: `<${keen}@example.com>` })) === null);
    await recordOutcome(keen, "demo", null, "test");
    await keepReply({ prospectId: keen, text: "Does it work with Google Calendar?" });
    check("a question after the demo doesn't undo the demo", (await state(keen)).status === "demo");

    const later = await add();
    await keepReply({ prospectId: later, text: "Not right now, try me again in March", receivedAt: at("05") });
    check("not now: kept with the day", (await state(later)).reason === "not_now" && (await next(later)) === "Write again on 1 March 2027.");
    const dueOn = async (d: string) => (await dueAgain(new Date(d))).filter((x) => ids.includes(x.prospectId)).map((x) => x.prospectId);
    check("due on that day, not before", (await dueOn("2027-02-27T12:00:00Z")).length === 0 && (await dueOn("2027-03-02T12:00:00Z")).join() === later);

    const no = await add();
    await keepReply({ prospectId: no, text: "No thanks, way too expensive for us." });
    const s = await state(no);
    check("a no with a reason: stopped, and the reason is kept", s.status === "do_not_contact" && s.reached.has("lost"));
    await keepReply({ prospectId: no, text: "Actually, call me in March" });
    check("… and stays stopped whatever comes after", (await state(no)).status === "do_not_contact" && /asked us to stop before/.test((await next(no)) ?? "") && !(await dueOn("2027-06-01T12:00:00Z")).includes(no));

    await keepReply({ prospectId: later, text: "Please take us off your list" });
    check("asked to stop since: no longer due", (await dueOn("2027-03-02T12:00:00Z")).length === 0);

    const away = await add();
    await keepReply({ prospectId: away, text: "I'm on annual leave until 18 January.", subject: "Automatic reply: Phones", receivedAt: at("05") });
    check("a machine's answer isn't a reply", (await state(away)).status === "contacted");
    check("a prospect that isn't there", (await keepReply({ prospectId: randomUUID(), text: "hi" })) === null);

    console.log("\nA person can correct it");
    const odd = await add();
    const o = (await keepReply({ prospectId: odd, text: "The pipes here are older than my grandmother" }))!;
    check("unclear: marked as a guess", o.decidedBy === "guess" && o.reason === "other");
    check("corrected", (await correctReply(o.id, "too_small")) && (await state(odd)).reason === "too_small");
    check("corrected to a stop", (await correctReply(o.id, "unsubscribe")) && (await state(odd)).status === "do_not_contact");
    check("a stop is not taken back", (await correctReply(o.id, "interested")) && (await state(odd)).status === "do_not_contact" && (await db.query.prospectReplies.findFirst({ where: eq(prospectReplies.id, o.id) }))!.stop);
    check("a made-up reason is refused", !(await correctReply(o.id, "toString" as never)));

    console.log("\nAnswers that led to a demo");
    const won = await add();
    const w = (await keepReply({ prospectId: won, text: "My customers want to talk to a real person, not a robot" }))!;
    await keepAnswer(w.id, "It hands over the moment they ask for a person. Want to hear one?");
    const mine = async () => (await loadHeard()).filter((x) => ids.includes(x.prospectId));
    check("not until there is one", objections(await mine()).find((x) => x.reason === "distrusts_ai")?.turned === 0);
    await recordOutcome(won, "demo", null, "test");
    const best = objections(await mine()).find((x) => x.reason === "distrusts_ai")!;
    check("then it is kept for next time", best.turned === 1 && best.answers[0].startsWith("It hands over") && best.trades[0].trade === "Plumbing", JSON.stringify(best));
  } finally {
    if (ids.length) {
      await db.delete(prospectOutcomes).where(inArray(prospectOutcomes.prospectId, ids));
      await db.delete(prospects).where(inArray(prospects.id, ids));
    }
  }
  check("the test left nothing behind", ids.length > 0 && (await db.query.prospectReplies.findMany({ where: inArray(prospectReplies.prospectId, ids) })).length === 0);

  console.log("\nWhy we lost, this week");
  const to = new Date("2027-01-15T12:00:00Z"); let n = 0;
  const say = (reason: Heard["reason"], trade: string, daysAgo: number, more: Partial<Heard> = {}): Heard => ({
    prospectId: `p${n++}`, reason, trade, text: "", detail: null, answer: null, play: null, at: new Date(to.getTime() - daysAgo * 86400_000), turned: false, guess: false, ...more });
  const heard = [
    ...Array.from({ length: 4 }, () => say("distrusts_ai", "Plumbing", 2)), ...Array.from({ length: 2 }, () => say("distrusts_ai", "Plumbing", 9)),
    say("price", "Plumbing", 1), say("interested", "Plumbing", 1), say("has_solution", "Dental", 3, { detail: "Weave" }), say("has_solution", "Dental", 3, { detail: "Weave" }),
    say("out_of_office", "Dental", 1), say("unsubscribe", "Dental", 1),
  ];
  const report = whyWeLost([...heard, { ...heard[0], at: to }], to);
  check("counts businesses, not messages, and no machines", report.replies === 9 && report.interested === 1, `${report.replies}`);
  check("the top reason by trade, and the week before", JSON.stringify(report.rows[0]) === JSON.stringify({ trade: "Plumbing", replies: 6, top: [{ label: "Doesn't want AI", count: 4, before: 2 }, { label: "Price", count: 1, before: 0 }] }), JSON.stringify(report.rows[0]));
  check("what to try answers the top reason", report.tryNext?.reason === "distrusts_ai" && report.tryNext.count === 6 && report.tryNext.of === 8 && /handover/.test(report.tryNext.idea), JSON.stringify(report.tryNext));
  check("too few to call it a pattern: nothing suggested", whyWeLost(heard.slice(0, FEW - 1), to).tryNext === null);
  check("guesses don't count towards a suggestion", whyWeLost(heard.map((x) => ({ ...x, guess: true })), to).tryNext === null);
  check("what they use instead", objections(heard).find((x) => x.reason === "has_solution")?.named[0]?.name === "Weave");
  check("nothing heard: an empty report", whyWeLost([], to).rows.length === 0 && objections([]).length === 0);

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
