import { readFileSync } from "node:fs";
import { like } from "drizzle-orm";
import { db, appointments, contacts, conversations, events, messages, tenants } from "@/server/db";
import { reasonIn, whyNot } from "@/server/features/why-not";
import { testSlug } from "./test-tenant";

/**
 * Why customers didn't book: reading one message, then adding them up beside a
 * second business whose conversations must never count.
 *
 *   npm run why-not:test            (add -- --show to list what it gets wrong)
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}
type Row = { said: string; reason: string | null };
const NOW = new Date("2026-06-15T18:00:00Z"), ago = (hours: number) => new Date(NOW.getTime() - hours * 3600_000);

/** `right`: of everything. `trusted`: of the reasons it gave, how many were right. */
function score(file: string) {
  const rows = JSON.parse(readFileSync(file, "utf8")) as Row[];
  const got = rows.map((r) => ({ ...r, got: reasonIn(r.said) })), gave = got.filter((g) => g.got);
  if (process.argv.includes("--show")) for (const g of got) if (g.got !== g.reason) console.log(`    ${g.reason} → ${g.got}: ${g.said}`);
  return { n: rows.length, right: got.filter((g) => g.got === g.reason).length / rows.length, trusted: gave.filter((g) => g.got === g.reason).length / gave.length };
}
const pct = (n: number) => `${Math.round(n * 100)}%`;

async function main() {
  console.log("\nReading one message");
  const SETS: [string, number, number][] = [["scripts/why-not-unseen.json", 0.9, 0.95], ["scripts/why-not-blind.json", 0.9, 0.95],
    // Never tuned on: the honest measure. First run: 70% right, 89% of its reasons right, 56% of reasons found. Don't write rules from it.
    ["scripts/why-not-blind-2.json", 0.65, 0.85]];
  for (const [file, right, trusted] of SETS) {
    const r = score(file);
    check(`${file}: ${r.n} messages`, r.right >= right && r.trusted >= trusted, `right ${pct(r.right)}, and ${pct(r.trusted)} of the reasons it gives are right`);
  }

  const base = await testSlug("why-not-test"), mine = like(tenants.slug, `${base}%`);
  await db.delete(tenants).where(mine);
  const business = async (n: string) => (await db.insert(tenants).values({ name: n, slug: `${base}-${n}` }).returning())[0].id;
  type Talk = { hours?: number; contactId?: string; thread?: string; replies?: string[] };
  const talk = async (tenantId: string, said: string[], o: Talk = {}) => {
    const contactId = o.contactId ?? (await db.insert(contacts).values({ tenantId, displayName: "Test" }).returning())[0].id;
    const at = ago(o.hours ?? 48);
    const [c] = await db.insert(conversations).values({ tenantId, contactId, channel: o.thread ? "voice" : "sms", externalThreadId: o.thread, createdAt: at, lastMessageAt: at }).returning();
    const row = { tenantId, conversationId: c.id, channel: c.channel };
    if (said.length) await db.insert(messages).values(said.map((body, i) => ({ ...row, direction: "inbound" as const, authorType: "contact" as const, body, createdAt: new Date(at.getTime() - (said.length - i) * 60_000) })));
    for (const body of o.replies ?? []) await db.insert(messages).values({ ...row, direction: "outbound", authorType: "ai", body, status: "sent", createdAt: at });
    return { contactId, id: c.id };
  };

  try {
    console.log("\nAdding them up");
    const a = await business("a"), b = await business("b");
    const dear = await talk(a, ["How much is a full groom?", "That's too expensive for me"]);
    await talk(a, ["It's a bit steep", "Actually we've gone with someone else"]);
    await talk(a, ["Hi, do you do nails?"], { replies: ["Yes. Is that too expensive for you?"] });
    const r = await whyNot(a, 30, NOW), by = Object.fromEntries(r.said.map((x) => [x.reason, x.count]));
    check("each person once, by the last reason they gave", r.people === 3 && by.price === 1 && by.elsewhere === 1, JSON.stringify(by));
    check("what the assistant said is never the reason", r.didntSay === 1);
    check("and what they last said is shown instead", r.lastWords.length === 1 && r.lastWords[0].words === "Hi, do you do nails?");
    const e = r.said.find((x) => x.reason === "price")!.examples[0];
    check("with their words and where to read them", e.words === "That's too expensive for me" && e.conversationId === dear.id);

    console.log("\nWho isn't counted");
    const before = (await whyNot(a, 30, NOW)).people;
    const booked = await talk(a, ["Too expensive, but go on then"]);
    await db.insert(appointments).values({ tenantId: a, contactId: booked.contactId, service: "Groom", startsAt: NOW, endsAt: NOW, status: "cancelled", createdAt: ago(47) });
    const back = await talk(a, ["Too expensive"]);
    await talk(a, ["Hello again"], { contactId: back.contactId, hours: 2 });
    await talk(a, ["Too expensive"], { hours: 3 });
    await talk(a, ["Too expensive"], { hours: 24 * 40 });
    await talk(a, ["Too expensive"], { thread: "browser_1" });
    await talk(a, []);
    const staff = await talk(a, ["That's too expensive, get me a manager"]);
    await db.insert(events).values({ tenantId: a, type: "escalated_to_human", conversationId: staff.id, payload: {} });
    const after = await whyNot(a, 30, NOW);
    check("booked, talking again, still talking, too old, a test call, said nothing, or with your team", after.people === before, `${before} → ${after.people}`);

    const twice = await talk(a, ["I need to think about it"], { hours: 200 });
    await talk(a, ["It was too expensive sorry"], { contactId: twice.contactId, hours: 100 });
    const t = await whyNot(a, 30, NOW);
    check("two conversations with one person are one", t.people === before + 1 && !t.said.some((x) => x.reason === "deciding"));
    for (let i = 0; i < 5; i++) await talk(a, [`Too expensive ${"x".repeat(200)}`]);
    const many = (await whyNot(a, 30, NOW)).said[0];
    check("the commonest first, three examples, long ones cut", many.reason === "price" && many.count === 7 && many.examples.length === 3 && many.examples.every((x) => x.words.length <= 140), `${many.reason} ${many.count}`);
    check("another business sees none of it", (await whyNot(b, 30, NOW)).people === 0);

    const code = readFileSync("src/server/features/why-not.ts", "utf8");
    check("nothing in it can send, write or ask a model", !/\bdeliver\(|db\.(?:insert|update|delete)/.test(code) && [...code.matchAll(/from "([^"]+)"/g)].every((m) => ["drizzle-orm", "@/server/db"].includes(m[1])));
  } finally {
    await db.delete(tenants).where(mine);
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
