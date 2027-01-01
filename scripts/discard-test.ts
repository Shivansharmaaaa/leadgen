import { eq } from "drizzle-orm";
import { db, tenants, contacts, conversations, messages } from "@/server/db";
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

    {
      // Through the real call path: fixed words at once, no model, and no sales call afterwards.
      const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: "Sam Carter" }).returning();
      const [thread] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel: "voice", externalThreadId: "crisis" }).returning();
      ScriptedProvider.reset();
      const say = async (body: string) => {
        await db.insert(messages).values({ tenantId: tenant.id, conversationId: thread.id, direction: "inbound", channel: "voice", authorType: "contact", body });
        const out: string[] = [];
        for await (const ev of runVoiceTurn({ conversationId: thread.id })) if (ev.type === "sentence") out.push(ev.text);
        return out.join(" ");
      };
      const first = await say("I will kill myself"), next = await say("I don't know");
      check("talk of suicide gets the fixed reply, not the model", first.startsWith("I'm really sorry you're going through this") && first.includes("988"), first);
      check("and so does what they say next", next.startsWith("I'm still here") && next.includes("988"), next);
      ScriptedProvider.enqueue("No problem. What can I help you with?");
      check("until they take it back", /What can I help/.test(await say("Sorry, I was just testing it, my furnace is broken")));
    }
  } finally {
    await db.delete(tenants).where(eq(tenants.id, tenant.id));
  }
  console.log(failures ? `\n✗ ${failures} failed` : "\n✓ all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
