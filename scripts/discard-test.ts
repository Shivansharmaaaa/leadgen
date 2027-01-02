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

    const { NO_GUESS, NO_DIY } = await import("@/server/agent/no-diagnosis");
    const bang = "My furnace is making a banging noise.";
    for (const [s, out] of [
      ["It could be the ignition system or a heat exchanger.", NO_GUESS], ["Sounds like a loose part.", NO_GUESS], ["It's probably the blower motor.", NO_GUESS], ["You might have a clogged filter.", NO_GUESS],
      ["Banging often means the burners are dirty.", NO_GUESS], ["If it's making that noise, it could be the igniter.", NO_GUESS],
      ["That might be the igniter, so let's get someone out tomorrow at 10.", `${NO_GUESS} Let's get someone out tomorrow at 10.`],
      ["Try resetting the breaker.", NO_DIY], ["You can try changing the air filter.", NO_DIY], ["Have you tried relighting the pilot light?", NO_DIY],
    ]) check(`no diagnosis by phone: '${s}'`, screenSentence(s, false, bang) === out, String(screenSentence(s, false, bang)));
    for (const s of ["The technician will check the ignition system and heat exchanger.", "A technician can tell you whether it's the igniter.", "You can have a technician check the blower motor.", "It could be Tuesday or Wednesday.",
      "There may be a charge for refrigerant.", "Cleaning the coils is part of our maintenance plan.", "We can come Tuesday at 10 to look at the blower.", "Is it making the noise when it starts up?", "Is the thermostat set to heat?",
      "You can turn off the water at the main until we get there.", "That could be a cracked heat exchanger, which can leak carbon monoxide, so turn it off.", "It sounds like your furnace needs a look.", "You can change your appointment any time."]) {
      check(`said as written: '${s}'`, screenSentence(s, false, bang) === s, String(screenSentence(s, false, bang)));
    }
    check("the caller's own words are not a guess", screenSentence("Sounds like the capacitor needs replacing.", false, "Another firm said it's the capacitor.") === "Sounds like the capacitor needs replacing.");

    check("pop-star talk gets the short redirect", !screenScope("I think Justin Bieber is one of the coolest hip-hop artists", "Test").inScope);
    check("a real job that mentions music is still in scope", screenScope("the movie room in my house has no heat", "Test").inScope);

    await db.insert(knowledgeFacts).values([
      { tenantId: tenant.id, category: "services", key: "Offered", value: "furnace repair" },
      { tenantId: tenant.id, category: "services", key: "Not offered", value: "plumbing, roofing" },
    ]);
    const asked = async (body: string, reply = "Let's look at that leak.") => {
      const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: "Sam Carter" }).returning();
      const [conversation] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel: "voice", externalThreadId: body }).returning();
      await db.insert(messages).values({ tenantId: tenant.id, conversationId: conversation.id, direction: "inbound", channel: "voice", authorType: "contact", body });
      ScriptedProvider.reset();
      ScriptedProvider.enqueue(reply);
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
    const guessed = await asked(bang, "It could be the ignition system. Or it might be the heat exchanger. Would you like someone to come out?");
    check("a reply that guesses twice declines once and keeps its question", guessed.said.endsWith(`${NO_GUESS} Would you like someone to come out?`) && !/ignition|exchanger/.test(guessed.said), guessed.said);
    const small = await asked("Yeah.", "It could be the heat exchanger. What can I help with?");
    check("small talk is screened too", small.said.endsWith(`${NO_GUESS} What can I help with?`), small.said);
    const place = await asked("In which state are you in?");
    check("where the business is needs no model call", place.requests.length === 0 && !/\bI'm in\b/.test(place.said), place.said);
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
    {
      // Through the real call path: fixed words at once, no model, and no sales call afterwards.
      const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: "Sam Carter" }).returning();
      const [thread] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel: "voice", externalThreadId: "crisis" }).returning();
      ScriptedProvider.reset();
      let stays = false;
      const say = async (body: string) => {
        await db.insert(messages).values({ tenantId: tenant.id, conversationId: thread.id, direction: "inbound", channel: "voice", authorType: "contact", body });
        const out: string[] = [];
        for await (const ev of runVoiceTurn({ conversationId: thread.id })) {
          if (ev.type === "sentence") out.push(ev.text);
          if (ev.type === "escalated") stays = Boolean(ev.crisis);
        }
        return out.join(" ");
      };
      const first = await say("I will kill myself"), next = await say("I don't know");
      check("talk of suicide gets the fixed reply, not the model", first.startsWith("I'm really sorry you're going through this") && first.includes("988"), first);
      check("and so does what they say next", next.startsWith("I'm still here") && next.includes("988"), next);
      for (let n = 0; n < 7; n++) await say(["yeah", "I can't do this", "why", "can I talk to someone", "ok", "no", "maybe"][n]);
      check("hurt as well: told to ring 911, and the line still stays open", (await say("I'm bleeding badly")).includes("call 911") && stays);
      check("however long they stay on", (await say("I don't know")).startsWith("I'm still here"));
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
