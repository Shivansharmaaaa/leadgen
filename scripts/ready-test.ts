import { inArray } from "drizzle-orm";
import { appointments, contactMemories, contacts, conversations, db, events, leads, messages, tenants } from "@/server/db";
import { installedYear, reachOf, readyToBuy, signsOf, strengthOf, type Person } from "@/server/audience/ready";
import { testSlug } from "./test-tenant";

/**
 * Who a business is told is ready to buy, and who must never be on that list.
 *
 *   npm run ready:test
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${!ok && detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}
const now = new Date("2027-01-02T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86400_000);
const person = (o: Partial<Person> = {}): Person => ({
  country: "US", now, leads: [], visits: [], waiting: [], askedPrice: null, equipment: [], lastCampaign: null,
  contact: { displayName: "Ana", primaryPhone: "+16175550100", primaryEmail: "ana@example.com", smsConsent: false, emailConsent: false, doNotContact: false }, ...o,
});
const ids = (o: Partial<Person>) => signsOf(person(o)).map((s) => s.id).join();
const lead = (days: number, status = "qualified", service = "Water heater") => ({ status, service, urgency: null, at: ago(days) });
const visit = (days: number, status = "completed", service = "Drain cleaning") => ({ service, status, at: ago(days) });
const wrote = (days: number, body: string) => ({ conversationId: "c", body, at: ago(days) });

async function main() {
  console.log("\nSigns that someone is ready");
  check("a question nobody answered", ids({ waiting: [wrote(1, "Can you come and look at my boiler?")] }) === "unanswered");
  check("a visit that didn't happen", ids({ visits: [visit(5, "no_show")] }) === "missed_visit" && ids({ visits: [visit(5, "cancelled")] }) === "missed_visit");
  check("asked the price, never booked", ids({ leads: [lead(6)], askedPrice: ago(6) }) === "asked_price");
  check("asked about a job, never booked", ids({ leads: [lead(6)] }) === "enquired");
  check("yearly work a year on", ids({ visits: [visit(350, "completed", "Furnace tune-up")] }) === "due");
  check("a customer's own rhythm", ids({ visits: [visit(200, "completed", "Office clean"), visit(150, "completed", "Office clean"), visit(100, "completed", "Office clean"), visit(48, "completed", "Office clean")] }) === "due");
  check("repair after repair", ids({ visits: [visit(200, "completed", "Burst pipe repair"), visit(40, "completed", "Leak repair")] }) === "repeat_repairs");
  check("old equipment", ids({ equipment: [{ value: "Carrier furnace, installed 2011", at: ago(300) }] }) === "ageing");

  console.log("\nAnd what isn't one");
  const coming = visit(-3, "confirmed");
  for (const [label, o] of [
    ["a thank-you is not a question", { waiting: [wrote(1, "Ok thanks, bye!")] }],
    ["a chat still going on", { waiting: [wrote(0.001, "Do you fix boilers?")] }],
    ["an enquiry with a visit booked", { leads: [lead(6)], visits: [coming] }],
    ["an enquiry that became a job", { leads: [lead(30)], visits: [visit(20)] }],
    ["an enquiry marked lost, won or unqualified", { leads: [lead(6, "lost")] }],
    ["an older enquiry when the newest was lost", { leads: [lead(6, "lost"), lead(40)] }],
    ["an enquiry from a year ago", { leads: [lead(365)] }],
    ["drain cleaning a year ago", { visits: [visit(350)] }],
    ["a plain service visit a year ago", { visits: [visit(350, "completed", "service visit")] }],
    ["yearly work three months ago", { visits: [visit(90, "completed", "Annual boiler service")] }],
    ["yearly work three years ago", { visits: [visit(1100, "completed", "Annual boiler service")] }],
    ["a cancelled visit followed by a finished one", { visits: [visit(20, "cancelled"), visit(5)] }],
    ["a newer machine", { equipment: [{ value: "Heat pump installed 2022", at: ago(30) }] }],
    ["an old house", { equipment: [{ value: "House built 1970", at: ago(30) }] }],
    ["someone written to last week", { leads: [lead(30)], lastCampaign: ago(7) }],
  ] as [string, Partial<Person>][]) check(label, ids(o) === "", ids(o));
  check("anyone who said stop, whatever else is true", ids({ contact: { ...person().contact, doNotContact: true }, leads: [lead(3)], waiting: [wrote(1, "Hello?")] }) === "");
  check("a written question still counts when a visit is booked", ids({ waiting: [wrote(1, "What time are you coming?")], visits: [coming] }) === "unanswered");
  check("ages are read from a year or from “years old”", installedYear("Boiler is 15 years old", now) === 2012 && installedYear("AC from 2009", now) === 2009 && installedYear("My son is 15 years old", now) === null);

  console.log("\nStrongest and most recent first");
  const s = (o: Partial<Person>) => strengthOf(signsOf(person(o)), now);
  check("an unanswered question beats an enquiry", s({ waiting: [wrote(1, "Can you help?")] }) > s({ leads: [lead(2)] }));
  check("asking the price beats only asking", s({ leads: [lead(6)], askedPrice: ago(6) }) > s({ leads: [lead(6)] }));
  check("a recent enquiry beats an old one", s({ leads: [lead(3)] }) > 2 * s({ leads: [lead(60)] }));
  check("two signs beat one", s({ leads: [lead(6)], equipment: [{ value: "Boiler installed 2008", at: ago(6) }] }) > s({ leads: [lead(6)] }));

  console.log("\nWho may contact them, and how");
  const c = person().contact;
  check("no recorded agreement, no message from the assistant", reachOf(person({ leads: [lead(3)] })).ai.length === 0);
  check("agreement to texts only means texts only", reachOf(person({ contact: { ...c, smsConsent: true } })).ai.join() === "text");
  check("a recent enquirer can be rung in the US", /^You can ring/.test(reachOf(person({ leads: [lead(60)] })).person!));
  check("an enquirer from four months ago: not in the US, yes in Canada", /^Too long/.test(reachOf(person({ leads: [lead(120)] })).person!) && /^You can ring/.test(reachOf(person({ country: "CA", leads: [lead(120)] })).person!));
  check("a customer from a year ago can be rung, from two years ago not", /^You can/.test(reachOf(person({ visits: [visit(365)] })).person!) && /^Too long/.test(reachOf(person({ visits: [visit(730)] })).person!));
  check("the UK is told to check TPS", /TPS/.test(reachOf(person({ country: "GB", leads: [lead(3)] })).person!));
  check("someone who said stop gets neither", reachOf(person({ contact: { ...c, smsConsent: true, doNotContact: true } })).ai.length === 0 && reachOf(person({ contact: { ...c, doNotContact: true } })).person === null);

  console.log("\nFrom the real records");
  const slug = await testSlug("ready-test");
  const made = await db.insert(tenants).values(["a", "b"].map((x) => ({ name: "Ready Test", slug: `${slug}-${x}`, country: "US" }))).returning();
  const [one, two] = made;
  try {
    const add = async (tenantId: string, displayName: string, more: object = {}) => (await db.insert(contacts).values({ tenantId, displayName, primaryPhone: `+1617555${String(Math.floor(Math.random() * 9000) + 1000)}`, ...more }).returning())[0];
    const thread = async (contact: typeof contacts.$inferSelect, log: [("inbound" | "outbound"), string, number, ("sent" | "received" | "held_for_review")][], externalThreadId: string | null = null) => {
      const [t] = await db.insert(conversations).values({ tenantId: contact.tenantId, contactId: contact.id, channel: "webchat", externalThreadId, lastMessageAt: ago(log.at(-1)![2]) }).returning();
      await db.insert(messages).values(log.map(([direction, body, d, status]) => ({ tenantId: contact.tenantId, conversationId: t.id, direction, channel: "webchat" as const, authorType: direction === "inbound" ? "contact" as const : "ai" as const, body, status, createdAt: ago(d) })));
      return t;
    };
    const held = await add(one.id, "Held Reply"), answered = await add(one.id, "Answered"), priced = await add(one.id, "Priced"), stopped = await add(one.id, "Stopped", { doNotContact: true }),
      tester = await add(one.id, "Owner Testing"), chased = await add(one.id, "Chased"), other = await add(two.id, "Other Business"), robot = await add(one.id, "Robot", { tags: ["ai_caller"] });
    const waiting = await thread(held, [["inbound", "Is anyone free on Monday?", 2, "received"], ["outbound", "It's $150.", 2, "held_for_review"]]);
    await thread(answered, [["inbound", "Is anyone free?", 2, "received"], ["outbound", "Yes, Monday at 9.", 1.9, "sent"]]);
    await thread(priced, [["inbound", "How much is a new water heater?", 4, "received"], ["outbound", "I'll check with the team.", 3.9, "sent"]]);
    await thread(stopped, [["inbound", "Hello? Anyone?", 2, "received"]]);
    await thread(tester, [["inbound", "Testing, can you hear me?", 2, "received"]], "browser_1");
    await thread(robot, [["inbound", "What do you charge for a leak?", 1, "received"]]);
    await thread(other, [["inbound", "Can you come today?", 1, "received"]]);
    await db.insert(leads).values([priced, chased].map((x) => ({ tenantId: one.id, contactId: x.id, status: "qualified" as const, service: "Water heater", sourceChannel: "webchat" as const, createdAt: ago(4) })));
    await db.insert(events).values({ tenantId: one.id, contactId: chased.id, type: "campaign_message", payload: {}, createdAt: ago(3) });
    await db.insert(contactMemories).values({ tenantId: one.id, contactId: answered.id, kind: "equipment", key: "furnace", value: "Trane furnace installed 2009" });
    await db.insert(appointments).values({ tenantId: one.id, contactId: priced.id, service: "Old job", status: "completed", startsAt: ago(400), endsAt: ago(400) });

    const { people, total } = await readyToBuy(one.id, 15, now);
    const seen = people.map((p) => `${p.name}: ${p.signs.map((x) => x.id).join("+")}`);
    check("the right people, strongest first", seen.join(" | ") === "Priced: asked_price | Held Reply: unanswered | Answered: ageing", seen.join(" | "));
    check("a reply held back counts as no answer, and links to the thread", people.find((p) => p.name === "Held Reply")?.conversationId === waiting.id);
    check("the limit keeps the strongest and still counts everyone", total === 3 && (await readyToBuy(one.id, 1, now)).people[0].name === people[0].name && (await readyToBuy(one.id, 1, now)).total === 3);
    check("another business's people never appear", !JSON.stringify(people).includes("Other Business") && (await readyToBuy(two.id, 15, now)).people.length === 1);
    check("an unknown business gets nothing", (await readyToBuy("00000000-0000-0000-0000-000000000000")).total === 0);
  } finally {
    await db.delete(tenants).where(inArray(tenants.id, made.map((t) => t.id)));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
