import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, messageVariants, prospectOutcomes, prospectReplies, prospects } from "@/server/db";
import { loadDesk } from "@/server/marketing/desk";
import { recordOutcome } from "@/server/marketing/store";

/** The outreach page's lists and buttons. Invented businesses; nothing sent. Run: npm run outreach-page:test */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
}
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };

async function main() {
  delete process.env.ADMIN_PASSWORD;
  const act = await import("@/app/admin/outreach/actions");
  /** Outside a request the page can't be refreshed, and that is the last thing an action does. */
  const run = async (fn: (b: undefined, f: FormData) => Promise<{ error?: string; saved?: string } | undefined>, o: Record<string, string>) => {
    try { return (await fn(undefined, form(o)))?.error ?? "saved"; } catch (e) { if (/static generation store|incrementalCache/i.test((e as Error).message)) return "saved"; throw e; }
  };
  const ids: string[] = [], run6 = randomUUID().slice(0, 6);
  const add = async (phone: string | null = null) => {
    const [p] = await db.insert(prospects).values({ name: `Desk test ${run6} ${ids.length}`, trade: "Plumbing", country: "US", domain: `${randomUUID()}.example`, phone }).returning();
    ids.push(p.id); await recordOutcome(p.id, "contacted", null, "test", "private_demo"); return p.id;
  };
  const mine = <T extends { prospectId: string }>(l: T[]) => l.filter((m) => ids.includes(m.prospectId));
  const next = async (id: string) => (await db.query.prospects.findFirst({ where: eq(prospects.id, id) }))!.nextAction;
  try {
    console.log("\nAdding a reply");
    const keen = await add(), unclear = await add(), gone = await add();
    check("nobody chosen, or nothing pasted: says so", /Choose/.test(await run(act.pasteReply, { business: "x", text: "hi" })) && /Paste/.test(await run(act.pasteReply, { business: keen, text: "  " })) && /isn't in the list/.test(await run(act.pasteReply, { business: randomUUID(), text: "hi" })));
    await run(act.pasteReply, { business: keen, text: "How much is it?\n\nOn Mon, Jan 4, 2027, Sam <sam@example.com> wrote:\n> Reply \"no\" and I won't write again." });
    await run(act.pasteReply, { business: unclear, text: "Hmm, the cat sat on my diary." });
    await run(act.pasteReply, { business: gone, text: "Please take us off your list" });
    let d = await loadDesk();
    check("a question waits for an answer, without the quoted part", mine(d.toAnswer).map((m) => `${m.prospectId} ${m.text}`).join() === `${keen} How much is it?`, JSON.stringify(mine(d.toAnswer)));
    check("an unclear one waits to be read", mine(d.toRead).map((m) => m.prospectId).join() === unclear);
    check("one that said stop is in neither", ![...d.toAnswer, ...d.toRead, ...d.due].some((m) => m.prospectId === gone));
    check("those written to come first in the list", d.businesses.findIndex((b) => b.id === keen) < d.businesses.length - d.businesses.filter((b) => !ids.includes(b.id)).length || d.businesses.length === ids.length);

    console.log("\nA person sorts it");
    const read = mine(d.toRead)[0].id;
    check("a made-up reason, a past day or an unknown reply: refused", /Choose what/.test(await run(act.sortReply, { id: `${read}`, reason: "toString" })) && /still to come/.test(await run(act.sortReply, { id: `${read}`, reason: "not_now", day: "2020-01-01" })) && /isn't here/.test(await run(act.sortReply, { id: "99999999999", reason: "price" })));
    const soon = new Date(Date.now() + 40 * 86400_000), day = soon.toISOString().slice(0, 10);
    await run(act.sortReply, { id: `${read}`, reason: "not_now", day });
    d = await loadDesk();
    check("sorted: no longer waiting, and the day is kept", mine(d.toRead).length === 0 && /^Write again on/.test((await next(unclear)) ?? ""), String(await next(unclear)));
    check("due on that day, not before", mine(d.due).length === 0 && mine((await loadDesk(new Date(soon.getTime() + 86400_000))).due).map((m) => m.prospectId).join() === unclear);

    console.log("\nAnswering");
    await run(act.saveAnswer, { id: `${mine(d.toAnswer)[0].id}`, answer: "Here is the price list." });
    check("answered: no longer waiting", mine((await loadDesk()).toAnswer).length === 0);
    const twin = await add("+12025550162"), other = await add("+12025550162");
    await run(act.pasteReply, { business: twin, text: "Sounds good, tell me more" });
    check("interested: waiting", mine((await loadDesk()).toAnswer).some((m) => m.prospectId === twin));
    await run(act.pasteReply, { business: other, text: "Stop emailing me" });
    check("the same phone said stop under another name: not suggested", !mine((await loadDesk()).toAnswer).some((m) => m.prospectId === twin));

    console.log("\nDemos");
    const shown = await add(), before = await add(), said = (await import("@/server/marketing/objections")).keepReply;
    await said({ prospectId: before, text: "Our customers want to talk to a real person" });
    await run(act.pasteReply, { business: shown, text: "We already use Smith.ai for that, but yes, show me" });
    await run(act.sortReply, { id: `${(await db.query.prospectReplies.findFirst({ where: eq(prospectReplies.prospectId, shown) }))!.id}`, reason: "interested" });
    const wait = (await loadDesk()).toAnswer.find((m) => m.prospectId === shown);
    check("the brief is there before answering", Boolean(wait) && (await loadDesk()).briefs.get(shown)?.said.length === 1);
    await run(act.saveAnswer, { id: `${wait?.id}`, answer: "Tuesday at ten.", demo: "on" });
    const b = (await loadDesk()).demos.find((x) => x.id === shown);
    check("agreed: in the demo list, no longer waiting", Boolean(b) && !(await loadDesk()).toAnswer.some((m) => m.prospectId === shown));
    check("the brief knows what the trade says, and how often", (b?.likely.find((l) => l.label === "Doesn't want AI")?.count ?? 0) >= 1 && b!.likely.length >= 3, JSON.stringify(b?.likely));
    check("always careful about price, and about being new", b!.careful.some((c) => /price/.test(c)) && b!.careful.some((c) => /new/.test(c)) && b!.ask.length >= 3);
    check("how it went: made-up answer refused, and only for an open demo", /Choose how/.test(await run(act.endDemo, { id: shown, went: "toString" })) && /no open demo/.test(await run(act.endDemo, { id: before, went: "won" })) && /no open demo/.test(await run(act.endDemo, { id: "x", went: "won" })));
    await run(act.endDemo, { id: shown, went: "price" });
    const log = await db.query.prospectOutcomes.findMany({ where: eq(prospectOutcomes.prospectId, shown) });
    check("a no after the demo is kept with its reason, once", log.filter((e) => e.kind === "lost" && e.reason === "price").length === 1 && /no open demo/.test(await run(act.endDemo, { id: shown, went: "price" })) && !(await loadDesk()).demos.some((x) => x.id === shown));

    console.log("\nWordings");
    check("a bad one: says what is wrong", /price/.test(await run(act.addWording, { approach: "private_demo", part: "subject", text: "Only $5" })) && /which part/.test(await run(act.addWording, { approach: "private_demo", part: "constructor", text: "Hello" })));
    const words = `Who answers at {business}? ${run6}`;
    await run(act.addWording, { approach: "private_demo", part: "subject", text: words });
    const w = async () => (await loadDesk()).wordings.find((x) => x.text === words)!;
    check("a good one waits for approval", (await w()).status === "draft");
    await run(act.decideWording, { id: `${(await w()).id}`, decision: "approve" });
    check("approved, and its test is shown", (await w()).status === "live" && (await loadDesk()).tests.some((t) => t.arms.some((x) => x.text === words)));
    await run(act.decideWording, { id: `${(await w()).id}`, decision: "retire" });
    check("taken out", (await w()).status === "retired");

    console.log("\nSigned out");
    process.env.ADMIN_PASSWORD = "test-only";
    const refused = await Promise.all([act.pasteReply, act.sortReply, act.saveAnswer, act.endDemo, act.addWording, act.decideWording].map((fn) => fn(undefined, form({ id: "1" })).then(() => false, (e: Error) => e.message === "sign in required")));
    check("every button refuses", refused.every(Boolean));
  } finally {
    await db.delete(messageVariants).where(inArray(messageVariants.text, [`Who answers at {business}? ${run6}`]));
    if (ids.length) {
      await db.delete(prospectReplies).where(inArray(prospectReplies.prospectId, ids));
      await db.delete(prospectOutcomes).where(inArray(prospectOutcomes.prospectId, ids));
      await db.delete(prospects).where(inArray(prospects.id, ids));
    }
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
