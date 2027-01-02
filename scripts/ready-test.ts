import { and, eq, inArray } from "drizzle-orm";
import { appointments, contactMemories, contacts, conversations, db, events, leads, messages, tenants } from "@/server/db";
import { importOrders, ORDER, parseOrders } from "@/server/audience/orders";
import { installedYear, reachOf, readyToBuy, secondOrderGap, signsOf, strengthOf, type Person } from "@/server/audience/ready";
import { eraseContact } from "@/server/features/erasure";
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
  country: "US", now, leads: [], visits: [], waiting: [], askedPrice: null, equipment: [], lastCampaign: null, orders: [], secondOrderGap: null,
  contact: { displayName: "Ana", primaryPhone: "+16175550100", primaryEmail: "ana@example.com", smsConsent: false, emailConsent: false, doNotContact: false }, ...o,
});
const ids = (o: Partial<Person>) => signsOf(person(o)).map((s) => s.id).join();
const lead = (days: number, status = "qualified", service = "Water heater") => ({ status, service, urgency: null, at: ago(days) });
const visit = (days: number, status = "completed", service = "Drain cleaning") => ({ service, status, at: ago(days) });
const order = (days: number, state: "bought" | "left" | "off" = "bought", items = "Linen shirt") => ({ state, items, at: ago(days) });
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
  check("quick work isn't a breakdown", ids({ visits: [visit(200, "completed", "24 hour dog boarding"), visit(40, "completed", "Same-day dog boarding")] }) === "");
  check("a car's yearly test comes round too", ids({ visits: [visit(350, "completed", "MOT")] }) === "due");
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

  console.log("\nSigns from a shop's orders");
  const monthly = [order(121), order(90), order(60)];
  check("due again by their own rhythm", ids({ orders: [...monthly, order(31)] }) === "reorder");
  check("not yet due", ids({ orders: [...monthly, order(10)] }) === "");
  check("a regular gone quiet", ids({ orders: [order(200), order(170), order(140)] }) === "quiet" && ids({ orders: [order(900), order(870), order(840)] }) === "");
  check("a one-time buyer past the shop's usual gap, and not before it or long after", ids({ orders: [order(50)], secondOrderGap: 40 }) === "second_order" &&
    ids({ orders: [order(30)], secondOrderGap: 40 }) === "" && ids({ orders: [order(130)], secondOrderGap: 40 }) === "" && ids({ orders: [order(50)] }) === "");
  check("an unfinished checkout, until they buy", ids({ orders: [order(2, "left")] }) === "left_checkout" && ids({ orders: [order(2, "left"), order(1)] }) === "" && ids({ orders: [order(40, "left")] }) === "");
  check("a refunded order isn't a purchase", ids({ orders: [order(50, "off")], secondOrderGap: 40 }) === "");
  check("two orders on one day are one purchase", ids({ orders: [order(50), order(50.2)], secondOrderGap: 40 }) === "second_order");
  check("someone contacted lately, or who said stop, is left alone", ids({ orders: [...monthly, order(31)], lastCampaign: ago(3) }) === "" &&
    signsOf(person({ orders: [...monthly, order(31)], contact: { ...person().contact, doNotContact: true } })).length === 0);
  check("an enquiry that became an order is closed", ids({ leads: [lead(6)], orders: [order(2)] }) === "");
  check("the shop's gap needs five repeat customers", secondOrderGap(Array(4).fill([order(60), order(20)])) === null && Math.round(secondOrderGap([...Array(5).fill([order(60), order(20)]), [order(9)]])!) === 40);
  check("someone who ordered can be rung, a checkout alone isn't an order", /^You can/.test(reachOf(person({ orders: [order(90)] })).person!) && /^Too long/.test(reachOf(person({ orders: [order(2, "left")] })).person!));

  console.log("\nReading the file");
  const read = (csv: string) => { const r = parseOrders(csv, "US", now); if (!r.ok) throw new Error(r.error); return r.value!; };
  const H = "email,name,order date,items,total,status\n";
  const shop = read("\uFEFFName,Email,Financial Status,Accepts Marketing,Total,Created at,Lineitem name,Billing Name,Phone,Shipping Phone,Notes,Cancelled at,Phone\n" +
    '#1,BO@example.com,paid,yes,"1,045.00",2026-12-01 23:30:00 -0500,Linen shirt,Bo Ray,\'+16175550111,+16175550999,"two\nlines",,\n#1,BO@example.com,,,,,Wool hat,,,,,,\n' +
    "#2,cy@example.com,paid,no,20,2026-12-03 10:00:00 -0500,Socks,Cy,,,,2026-12-04 10:00:00 -0500,\n#3,,paid,no,20,2026-12-03 10:00:00 -0500,Socks,,,,,,\n#3,,,,,,Belt,,,,,,\n");
  check("Shopify: items on their own lines are one order, with its real time", shop.orders.length === 2 && shop.orders[0].items === "Linen shirt, Wool hat" && shop.orders[0].at.toISOString() === "2026-12-02T04:30:00.000Z" && shop.orders[0].total === 1045, JSON.stringify(shop));
  check("Shopify: the buyer's phone, never the delivery one", shop.orders[0].phone === "+16175550111" && shop.orders[1].phone === null);
  check("Shopify: a cancelled order is off", shop.orders[1].state === "off");
  check("a bad order is named once, by its line in the file", shop.problems.length === 1 && /^Line 6: no email/.test(shop.problems[0]), shop.problems.join(" | "));
  const plain = read(H + "a@example.com,Al,2026-12-01,Hat,10,paid\na@example.com,Al,2026-12-01,Hat,10,paid\nnope,Al,2026-12-01,Hat,10,paid\na@example.com,Al,12/01/2026,Hat,10,paid\na@example.com,Al,2026-02-31,Hat,10,paid\n" +
    "a@example.com,Al,2028-01-01,Hat,10,paid\na@example.com,Al,2026-12-01,Hat,ten,paid\na@example.com,Al,2026-12-01,Hat,10,maybe\n");
  check("the same row twice is one order, and every bad row is named", plain.orders.length === 1 && plain.problems.map((p) => p.match(/\d+/)![0]).join() === "4,5,6,7,8,9", plain.problems.join(" | "));
  const nasty = read(H + `n@example.com,"=HYPERLINK(""http://x"")",2026-12-01,<script>alert(1)</script>,10,paid\n`).orders[0];
  check("no formula and no markup gets in", !/^[=+\-@]/.test(nasty.name!) && !/[<>]/.test(nasty.items));
  check("a file without the columns, cut off, or too long is refused whole", !parseOrders("a,b\n1,2", "US").ok && !parseOrders(H + 'a@example.com,"Al', "US").ok &&
    !parseOrders(H + Array.from({ length: 5001 }, (_, i) => `a${i}@example.com,,2026-12-01,,,`).join("\n"), "US").ok);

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

    console.log("\nOrders in the real records");
    const day = (n: number) => ago(n).toISOString().slice(0, 10);
    const known = await add(one.id, "Known Buyer", { primaryEmail: "known@example.com", smsConsent: true, consentSource: "website form" });
    const no = await add(one.id, "Opted Out", { primaryEmail: "no@example.com", doNotContact: true });
    const gone = await add(one.id, "Erased", { primaryEmail: "gone@example.com" });
    await eraseContact(one.id, gone.id, "test");
    const csv = "email,phone,name,order date,items,total,status,accepts marketing\n" + [
      ...[95, 64, 33].map((d) => `KNOWN@example.com,,K,${day(d)},Linen shirt,45.00,paid,yes`),
      `new@example.com,,New Shopper,${day(2)},Wool hat,20.00,abandoned,yes`, `no@example.com,,No,${day(2)},Wool hat,20.00,abandoned,yes`,
      `other@example.com,${no.primaryPhone},No Again,${day(2)},Wool hat,20.00,abandoned,yes`, `gone@example.com,,Gone,${day(2)},Wool hat,20.00,abandoned,yes`,
      `shared@example.com,${known.primaryPhone},Shares A Phone,${day(2)},Scarf,20.00,abandoned,yes`,
    ].join("\n");
    const count = async (id: string) => (await db.select({ id: events.id }).from(events).where(and(eq(events.tenantId, id), eq(events.type, ORDER)))).length;
    const everyone = () => db.query.contacts.findMany({ where: eq(contacts.tenantId, one.id) });
    const first = await importOrders(one.id, "US", csv, now);
    check("orders are kept, and three who said no are left out", first.ok && first.value!.added === 5 && first.value!.leftOut === 3 && first.value!.people === 3, JSON.stringify(first));
    const after = await everyone(), again = await importOrders(one.id, "US", csv, now);
    check("the same file again adds nothing and nobody", again.ok && again.value!.added === 0 && again.value!.known === 5 && (await count(one.id)) === 5 && (await everyone()).length === after.length, JSON.stringify(again));
    const byEmail = (e: string) => after.find((c) => c.primaryEmail === e);
    check("nobody erased or opted out comes back", !byEmail("gone@example.com") && !byEmail("other@example.com"));
    check("a marketing tick is not consent, and consent on file is untouched", ["new@example.com", "shared@example.com"].every((e) => { const c = byEmail(e)!; return !c.smsConsent && !c.emailConsent && !c.consentSource; }) &&
      byEmail("known@example.com")!.smsConsent && !byEmail("known@example.com")!.emailConsent && byEmail("known@example.com")!.consentSource === "website form");
    check("two people on one number stay two people", byEmail("shared@example.com")!.id !== known.id && byEmail("shared@example.com")!.primaryPhone === null);
    const list = await readyToBuy(one.id, 15, now), signs = (name: string) => list.people.find((p) => p.name === name)?.signs.map((x) => x.id).join();
    check("they show in the list with their signs", signs("Known Buyer") === "reorder" && signs("New Shopper") === "left_checkout" && !list.people.some((p) => p.name === "Opted Out"));
    await importOrders(one.id, "US", csv.replaceAll("45.00,paid", "45.00,refunded"), now);
    check("a later file updates an order in place", (await count(one.id)) === 5 && !(await readyToBuy(one.id, 15, now)).people.some((p) => p.name === "Known Buyer"));
    await importOrders(two.id, "US", csv, now);
    check("the same file in two businesses stays apart", (await count(two.id)) === 8 && (await count(one.id)) === 5);
    await eraseContact(one.id, known.id, "test");
    check("erasing a customer erases their orders, and the file can't bring them back", (await count(one.id)) === 2 && (await importOrders(one.id, "US", csv, now)).ok && (await count(one.id)) === 2 && !(await everyone()).some((c) => c.primaryEmail === "known@example.com"));
    const both = await Promise.all([importOrders(two.id, "US", csv, now), importOrders(two.id, "US", csv, now)]);
    check("two imports at once can't double anything", both.some((r) => r.ok) && (await count(two.id)) === 8);
    check("an unknown business gets nothing", (await readyToBuy("00000000-0000-0000-0000-000000000000")).total === 0);
  } finally {
    await db.delete(tenants).where(inArray(tenants.id, made.map((t) => t.id)));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
