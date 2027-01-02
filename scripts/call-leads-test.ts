import { eq } from "drizzle-orm";
import { contacts, conversations, db, knowledgeFacts, leads, messages, tenants } from "@/server/db";
import { qualifyFromTranscript } from "@/server/agent/post-turn";
import { offeredService } from "@/server/core/services";
import { testSlug } from "./test-tenant";

/**
 * Every call about work becomes a lead, whatever the trade, and nothing said
 * later undoes a booking.
 *
 *   npm run call-leads:test
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${!ok && detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function main() {
  console.log("\nThe service in the business's own words");
  const plumber = ["Drain cleaning", "Water heater installation", "Water heater repair", "Leak detection", "Toilet repair"];
  for (const [said, service] of [
    ["My drains are backing up", "Drain cleaning"], ["I need a new water heater installation", "Water heater installation"], ["The water heater needs a repair", "Water heater repair"],
    ["there's a leak under the sink", "Leak detection"], ["Can I get some water?", null], ["Do you do cleaning?", null], ["the heater in my car", null],
  ] as const) check(`'${said}' → ${service ?? "none"}`, offeredService(said, plumber) === service, String(offeredService(said, plumber)));
  check("other forms of the word count", offeredService("can you groom my dog", ["Dog grooming"]) === "Dog grooming" && offeredService("I want my teeth whitened", ["Teeth whitening"]) === "Teeth whitening");
  check("another trade's words work too", offeredService("I want to extend my study permit", ["Express Entry permanent residency", "study permits", "post-graduation work permits (PGWP)"]) === "study permits");

  const slug = await testSlug("call-leads-test");
  const [listed, bare] = await db.insert(tenants).values(["a", "b"].map((x) => ({ name: "Call Leads", slug: `${slug}-${x}`, country: "US" }))).returning();
  try {
    await db.insert(knowledgeFacts).values([
      { tenantId: listed.id, category: "services", key: "Offered", value: "Drain cleaning, Repiping" }, { tenantId: listed.id, category: "pricing", key: "Water heater", value: "from $1,200" },
    ]);
    const call = async (tenantId: string) => {
      const [contact] = await db.insert(contacts).values({ tenantId }).returning();
      const [thread] = await db.insert(conversations).values({ tenantId, contactId: contact.id, channel: "voice" }).returning();
      const says = async (body: string) => {
        await db.insert(messages).values({ tenantId, conversationId: thread.id, direction: "inbound", channel: "voice", authorType: "contact", body });
        await qualifyFromTranscript(thread.id);
        return db.query.leads.findFirst({ where: eq(leads.conversationId, thread.id) });
      };
      return says;
    };

    console.log("\nA call becomes a lead");
    for (const said of ["I have a burst pipe under my sink", "My breaker keeps tripping", "Can I book a haircut for Saturday?", "I'd like to book an appointment for a cleaning", "Toothache, can I be seen this afternoon?", "Table for six on Friday at eight",
      "I'm thinking of selling my house", "My order hasn't arrived", "Hi, my dog's limping", "Toothache", "Do you deliver?"]) {
      const lead = await (await call(bare.id))(said);
      check(`'${said}'`, lead !== undefined && lead.service === null, JSON.stringify(lead?.service));
    }
    check("its own name for the work is used when it has one", (await (await call(listed.id))("How much for a water heater?"))?.service === "Water heater");
    const vague = await (await call(bare.id))("It's broken, when could you fit me in?");
    check("a fault with no service named is still a lead", vague !== undefined && vague.service === null, JSON.stringify(vague));
    for (const said of ["Hi there", "Thanks, bye", "What are your opening hours?", "Is this a real person?", "Good morning, can you hear me?", "Hi, this is Sam.", "Sorry, wrong number", "Hi, we can improve your SEO ranking"]) check(`not a lead: '${said}'`, !(await (await call(bare.id))(said)));

    console.log("\nUrgent means urgent");
    for (const [said, urgency] of [["Is there a haircut free today?", "this_week"], ["I'd like a baby photoshoot in June", "this_month"], ["My watch is broken, it was for the kids", "this_month"], ["My filling fell out and I'm in agony", "emergency"],
      ["I've been arrested", "emergency"], ["We have no heat and a baby in the house", "emergency"]] as const) {
      const lead = await (await call(bare.id))(said);
      check(`'${said}' → ${urgency}`, lead?.urgency === urgency, String(lead?.urgency));
    }

    console.log("\nLater words don't undo what was decided");
    const says = await call(bare.id);
    const first = (await says("My drain is blocked"))!;
    check("one lead per call", (await says("It's the kitchen one"))?.id === first.id);
    for (const status of ["booked", "won", "lost"] as const) {
      await db.update(leads).set({ status }).where(eq(leads.id, first.id));
      check(`${status} stays ${status}`, (await says("Great, thank you"))?.status === status);
    }
  } finally {
    await db.delete(tenants).where(eq(tenants.id, listed.id));
    await db.delete(tenants).where(eq(tenants.id, bare.id));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
