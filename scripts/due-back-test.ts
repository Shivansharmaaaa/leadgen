import { readFileSync } from "node:fs";
import { like } from "drizzle-orm";
import { db, appointments, contacts, conversations, messages, tenants } from "@/server/db";
import { dueBack } from "@/server/features/due-back";
import { testSlug } from "./test-tenant";

/**
 * Who is late for their next visit, against bookings with known gaps, beside a
 * second business whose bookings must never count.
 *
 *   npm run due-back:test
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const NOW = new Date("2026-06-15T18:00:00Z"), DAY = 86400_000;
type Status = "pending" | "confirmed" | "cancelled" | "completed" | "no_show";
type Person = Partial<typeof contacts.$inferInsert>;

async function main() {
  const base = await testSlug("due-back-test"), mine = like(tenants.slug, `${base}%`);
  await db.delete(tenants).where(mine);
  const business = async (n: string) => (await db.insert(tenants).values({ name: n, slug: `${base}-${n}` }).returning())[0].id;

  /** `ago`: days before NOW of each visit. Negative is a booking still to come. */
  const customer = async (tenantId: string, displayName: string, service: string, ago: (number | [number, Status, string?])[], more: Person = {}) => {
    const [c] = await db.insert(contacts).values({ tenantId, displayName, primaryPhone: "+15550100001", ...more }).returning();
    if (ago.length) await db.insert(appointments).values(ago.map((a) => {
      const [days, status, notes] = typeof a === "number" ? [a, "completed" as Status, undefined] : a;
      const startsAt = new Date(NOW.getTime() - days * DAY);
      return { tenantId, contactId: c.id, service, startsAt, endsAt: new Date(startsAt.getTime() + 3600_000), status, notes };
    }));
    return c.id;
  };
  const report = (t: string) => dueBack(t, NOW);
  const names = async (t: string) => (await report(t)).due.map((d) => d.name);

  try {
    console.log("\nTheir own pattern");
    const a = await business("own");
    await customer(a, "Late", "Full groom", [147, 105, 63]);
    await customer(a, "On time", "Full groom", [115, 73, 31]);
    await customer(a, "A day late", "Full groom", [127, 85, 43]);
    await customer(a, "Booked already", "Full groom", [147, 105, 63, [-4, "confirmed"]]);
    await customer(a, "In last week for nails", "Full groom", [147, 105, 63]).then((contactId) =>
      db.insert(appointments).values({ tenantId: a, contactId, service: "Nails", startsAt: new Date(NOW.getTime() - 6 * DAY), endsAt: new Date(NOW.getTime() - 6 * DAY), status: "completed" }));
    await customer(a, "No pattern", "Full groom", [400, 390, 60]);
    await customer(a, "Came once", "Full groom", [200]);
    await customer(a, "Never came", "Full groom", []);
    const r = await report(a), late = r.due[0];
    check("only the late one is listed", r.due.length === 1 && late.name === "Late", r.due.map((d) => d.name).join());
    check("with the numbers it came from", late.usualDays === 42 && late.daysSince === 63 && late.daysLate === 21 && late.visits === 3 && late.basis === "theirs", JSON.stringify(late));

    console.log("\nWhat counts as a visit");
    const v = await business("visits");
    await customer(v, "Unmarked", "Cut", [[147, "confirmed"], [105, "confirmed"], [63, "confirmed"]]);
    await customer(v, "Missed some", "Cut", [[147, "completed"], [105, "no_show"], [63, "cancelled"]]);
    await customer(v, "Never confirmed", "Cut", [[147, "pending"], [105, "pending"], [63, "pending"]]);
    await customer(v, "Two parts", "Cut", [148, 147, 105, 64, 63]);
    const vr = await report(v), parts = vr.due.find((d) => d.name === "Two parts");
    check("a past booking nobody marked counts; missed, cancelled and unconfirmed don't", vr.due.map((d) => d.name).sort().join() === "Two parts,Unmarked", vr.due.map((d) => d.name).join());
    check("one job in two parts isn't a gap of a day", parts?.usualDays === 42, String(parts?.usualDays));

    console.log("\nFrom other customers");
    const o = await business("others");
    for (let i = 0; i < 4; i++) await customer(o, `Regular ${i}`, "Service", [200 + i, 110 + i, 20 + i]);
    await customer(o, "Once", "Service", [150]);
    check("four who return is too few to judge by", !(await names(o)).includes("Once"));
    await customer(o, "Regular 4", "service ", [204, 114, 24]);
    const once = (await report(o)).due.find((d) => d.name === "Once");
    check("five is enough, and it says so", once?.basis === "others" && once.usualDays === 90, JSON.stringify(once));
    for (let i = 0; i < 20; i++) await customer(o, `One-off ${i}`, "Service", [150]);
    check("but not when most never return", !(await names(o)).some((n) => /^O/.test(n ?? "")));

    console.log("\nTwo people on one number");
    const f = await business("family");
    await customer(f, "Dana", "Lesson", [[61, "completed", "For Leo."], [54, "completed", "For Leo."], [47, "completed", "For Leo."], [33, "completed", "For Leo."], [60, "completed", "For Mia."], [32, "completed", "For Mia."], [4, "completed", "For Mia."]]);
    const fam = (await report(f)).due;
    check("the late one is named, and the other isn't", fam.length === 1 && fam[0].who === "Leo" && fam[0].usualDays === 7, JSON.stringify(fam.map((d) => [d.who, d.usualDays])));

    console.log("\nWho may be contacted");
    const c = await business("contact"), pattern = [147, 105, 63];
    await customer(c, "Call only", "Cut", pattern, { primaryEmail: "a@example.com" });
    await customer(c, "All three", "Cut", pattern, { primaryEmail: "b@example.com", smsConsent: true, emailConsent: true });
    await customer(c, "Consent, no number", "Cut", pattern, { primaryPhone: null, smsConsent: true });
    await customer(c, "Said stop", "Cut", pattern, { doNotContact: true, smsConsent: true });
    await customer(c, "An assistant", "Cut", pattern, { tags: ["ai_caller"] });
    await customer(c, "Long gone", "Cut", [900, 858, 816]);
    const angry = await customer(c, "Waiting for a reply", "Cut", pattern);
    const [talk] = await db.insert(conversations).values({ tenantId: c, contactId: angry, channel: "sms", aiPaused: true, lastMessageAt: new Date() }).returning();
    await db.insert(messages).values({ tenantId: c, conversationId: talk.id, channel: "sms", direction: "inbound", authorType: "contact", body: "You hurt my dog" });
    const cr = await report(c), via = (n: string) => cr.due.find((d) => d.name === n)?.contactableVia.join();
    check("no consent, no text or email", via("Call only") === "human_call", via("Call only"));
    check("consent opens both", via("All three") === "human_call,sms,email", via("All three"));
    check("consent without a number opens nothing", via("Consent, no number") === "", via("Consent, no number"));
    check("nobody who said stop, is waiting for an answer, or is long gone", cr.due.length === 3 && JSON.stringify(cr.leftOut) === JSON.stringify({ askedNotTo: 1, waitingForYou: 1, longGone: 1 }), JSON.stringify(cr.leftOut));

    console.log("\nApart, and read only");
    const empty = await business("empty"), er = await report(empty);
    check("another business sees none of it", er.due.length === 0 && er.visits === 0);
    const code = readFileSync("src/server/features/due-back.ts", "utf8") + readFileSync("src/app/results/due/page.tsx", "utf8");
    check("nothing in it can send or write", !/\bdeliver\b|db\.(?:insert|update|delete)|launchReactivation|sendCampaign/.test(code));
  } finally {
    await db.delete(tenants).where(mine);
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
