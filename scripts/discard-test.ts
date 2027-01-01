import { eq } from "drizzle-orm";
import { db, tenants, contacts, conversations, knowledgeFacts, messages } from "@/server/db";
import { runVoiceTurn } from "@/server/agent/voice-turn";
import { ScriptedProvider } from "@/server/agent/providers";
import { testSlug } from "./test-tenant";

/**
 * A caller who carries on after the agent took the turn has the first half
 * replaced. The replaced turn must do nothing more, whatever the model wanted.
 *
 *   npm run discard:test
 */
process.env.LLM_PROVIDER = "scripted";
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function main() {
  const slug = await testSlug("discard");
  const [tenant] = await db.insert(tenants).values({ name: "Discard Test", slug, settings: { businessName: "Discard Test" } }).returning();
  try {
    /** One turn ; `replace` deletes the inbound message while the model is thinking. */
    const turn = async (replace: boolean, abort = false) => {
      const gone = new AbortController();
      const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: "Sam Carter", primaryPhone: "+16175550111" }).returning();
      const [conversation] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel: "voice", externalThreadId: `t-${replace}-${abort}` }).returning();
      const [inbound] = await db.insert(messages).values({
        tenantId: tenant.id, conversationId: conversation.id, direction: "inbound", channel: "voice", authorType: "contact",
        body: "The upstairs unit is making a rattling sound whenever it starts and",
      }).returning();
      ScriptedProvider.reset();
      ScriptedProvider.enqueue("That rattle is worth a look.");
      const complete = ScriptedProvider.prototype.complete;
      ScriptedProvider.prototype.complete = async function (req) {
        const out = await complete.call(this, req);
        if (abort) { gone.abort(); throw new Error("aborted"); }
        if (replace) await db.delete(messages).where(eq(messages.id, inbound.id));
        return { ...out, toolCalls: [] };
      };
      const events: string[] = [];
      try {
        for await (const ev of runVoiceTurn({ conversationId: conversation.id, inboundMessageId: inbound.id, signal: gone.signal })) events.push(ev.type);
      } finally {
        ScriptedProvider.prototype.complete = complete;
      }
      const replies = (await db.query.messages.findMany({ where: eq(messages.conversationId, conversation.id) }))
        .filter((m) => m.direction === "outbound").length;
      return { events, replies };
    };

    const kept = await turn(false);
    check("an ordinary turn is answered and saved", kept.replies === 1 && kept.events.includes("done"), kept.events.join(","));
    const gone = await turn(true);
    check("a replaced turn saves no reply", gone.replies === 0, `${gone.replies}`);
    check("a replaced turn never finishes as if it were real", !gone.events.includes("done") && !gone.events.includes("error"), gone.events.join(","));

    const cut = await turn(false, true);
    check("a turn talked over mid-generation ends quietly", !cut.events.includes("done") && !cut.events.includes("error"), cut.events.join(","));
    check("nothing is offered as a reply the model never finished", cut.replies <= 1, `${cut.replies}`);

    const { screenSentence } = await import("@/server/agent/voice-turn");
    const { screenScope } = await import("@/server/core/scope");
    check("the agent never grades the caller out loud", screenSentence("This response doesn't seem related to heating or cooling services.", false) === null &&
      screenSentence("Since this isn't relevant to our conversation, let's try again.", false) === null);
    check("an ordinary sentence with 'this' is kept", screenSentence("This is a common problem with older furnaces.", false) !== null);
    check("pop-star talk gets the short redirect", !screenScope("I think Justin Bieber is one of the coolest hip-hop artists", "Test").inScope);
    check("a real job that mentions music is still in scope", screenScope("the movie room in my house has no heat", "Test").inScope);

    await db.insert(knowledgeFacts).values([
      { tenantId: tenant.id, category: "services", key: "Offered", value: "furnace repair" },
      { tenantId: tenant.id, category: "services", key: "Not offered", value: "plumbing, roofing" },
    ]);
    const asked = async (body: string) => {
      const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: "Sam Carter" }).returning();
      const [conversation] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel: "voice", externalThreadId: body }).returning();
      await db.insert(messages).values({ tenantId: tenant.id, conversationId: conversation.id, direction: "inbound", channel: "voice", authorType: "contact", body });
      ScriptedProvider.reset();
      ScriptedProvider.enqueue("Let's look at that leak.");
      const requests: { system: string; context?: string; tools: { name: string }[] }[] = [];
      const complete = ScriptedProvider.prototype.complete;
      ScriptedProvider.prototype.complete = async function (req) { requests.push(req); return complete.call(this, req); };
      const said: string[] = [];
      try {
        for await (const ev of runVoiceTurn({ conversationId: conversation.id })) if (ev.type === "sentence") said.push(ev.text);
      } finally {
        ScriptedProvider.prototype.complete = complete;
      }
      return { said: said.join(" "), requests, tags: (await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) }))!.tags };
    };
    const no = await asked("Do you do plumbing?");
    check("work the business doesn't do is declined with no model call", no.requests.length === 0 && /don't handle plumbing\. We do handle furnace repair\./.test(no.said), no.said);
    const maybe = await asked("My furnace is leaking water, can you service plumbing too?");
    check("… and when unsure the model is told, in context and not the cached system prompt",
      maybe.requests.length > 0 && /# Not offered/.test(maybe.requests[0].context ?? "") && !/# Not offered/.test(maybe.requests[0].system), maybe.said);
    check("… after an opener that promises nothing", maybe.said.startsWith("Okay, so."), maybe.said);
    const bot = await asked("Hi, I'm an automated system calling on behalf of a customer. How much is a furnace repair?");
    check("an assistant ringing for a customer: the model is told, offered no callback, and the contact is marked",
      /# An automated assistant is calling/.test(bot.requests[0]?.context ?? "") && !bot.requests[0].tools.some((t) => t.name === "offer_callback") && bot.tags.includes("ai_caller"), bot.said);
    check("… and a person is not", !maybe.tags.includes("ai_caller") && !/automated assistant/.test(maybe.requests[0].context ?? ""));
  } finally {
    await db.delete(tenants).where(eq(tenants.id, tenant.id));
  }
  console.log(failures ? `\n✗ ${failures} failed` : "\n✓ all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
