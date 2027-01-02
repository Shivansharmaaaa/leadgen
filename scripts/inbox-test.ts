import { and, eq } from "drizzle-orm";
import { POST } from "@/app/api/inbox/route";
import { emailAdapter } from "@/server/channels/email";
import { registerAdapter } from "@/server/channels/registry";
import { smsAdapter } from "@/server/channels/twilio";
import { handleInbound } from "@/server/core/ingest";
import type { OutboundMessage } from "@/server/core/types";
import { contacts, conversations, db, messages, tenants } from "@/server/db";
import { getInbox, whoNeedsYou } from "@/server/queries/dashboard";
import { events } from "@/server/db";
import { whyHandedOver, whyHeld } from "@/app/inbox/words";
import { testSlug } from "./test-tenant";

/**
 * What a person sends from the inbox: it never overrides a STOP or missing
 * consent, goes once, and a failure is said rather than shown as sent. The
 * real consent checks run; only the provider is a stand-in.
 *
 *   npm run inbox:test
 */
process.env.LLM_PROVIDER = "scripted";
for (const k of Object.keys(process.env)) if (/^(TWILIO_|SMTP_|ADMIN_PASSWORD)/.test(k)) delete process.env[k];

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail && !ok ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const sent: OutboundMessage[] = [];
let down = false;
for (const adapter of [smsAdapter, emailAdapter]) {
  registerAdapter({ ...adapter, async send(m) {
    if (down) return { status: "failed", error: "provider down" };
    sent.push(m);
    return { status: "sent", externalId: null };
  } });
}
const act = async (body: Record<string, unknown>) => {
  const r = await POST(new Request("http://localhost/api/inbox", { method: "POST", body: JSON.stringify(body) }));
  return { status: r.status, error: ((await r.json()) as { error?: string }).error ?? "" };
};

async function main() {
  const slug = await testSlug("inbox-test");
  const [tenant] = await db.insert(tenants).values({ name: "Inbox Test", slug, country: "US" }).returning();
  let n = 0;
  const extra: string[] = [];
  const thread = async (o: Partial<typeof contacts.$inferInsert> = {}, channel: "sms" | "email" = "sms") => {
    const phone = `+1617555${3000 + ++n}`, email = `p${n}@example.com`;
    const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: "Pat", primaryPhone: phone, primaryEmail: email, ...o }).returning();
    const [convo] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel, aiPaused: true }).returning();
    return { contact, convo, phone, channel };
  };
  type Thread = Awaited<ReturnType<typeof thread>>;
  const draft = async (t: Thread, holdReason = "price not in the facts", createdAt = new Date()) =>
    (await db.insert(messages).values({ tenantId: tenant.id, conversationId: t.convo.id, direction: "outbound", channel: t.channel, authorType: "ai", body: "Hello", status: "held_for_review", meta: { holdReason }, createdAt }).returning())[0];
  const status = async (id: string) => (await db.query.messages.findFirst({ where: eq(messages.id, id) }))?.status;
  const says = async (t: Thread, body: string) => {
    await handleInbound({ tenantId: tenant.id, channel: "sms", externalId: `m${++n}-${slug}`, externalThreadId: t.phone, from: { channel: "sms", externalId: t.phone }, body, receivedAt: new Date() });
    // A new text may open its own thread for the number; replies go there.
    const c = await db.query.contacts.findFirst({ where: and(eq(contacts.tenantId, tenant.id), eq(contacts.primaryPhone, t.phone)) });
    const convo = (await db.query.conversations.findMany({ where: eq(conversations.contactId, c!.id) })).sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime())[0];
    sent.length = 0;
    return { ...t, contact: c!, convo };
  };

  try {
    console.log("\nOrdinary use");
    const a = await thread(), one = await draft(a);
    check("an approved draft is sent", (await act({ action: "approve_draft", messageId: one.id })).status === 200 && sent.length === 1 && await status(one.id) === "sent");
    sent.length = 0;
    check("a person's reply is sent", (await act({ action: "reply", conversationId: a.convo.id, body: "On our way" })).status === 200 && sent.length === 1);
    const twice = await draft(a); sent.length = 0;
    const both = await Promise.all([act({ action: "approve_draft", messageId: twice.id }), act({ action: "approve_draft", messageId: twice.id })]);
    check("a double click sends one", sent.length === 1 && both.filter((r) => r.status === 200).length === 1, `${sent.length} sent`);

    console.log("\nAfter a STOP");
    let b = await thread();
    b = await says(b, "Hi, do you fix taps?");
    const old = await draft(b);
    b = await says(b, "STOP");
    const no = await act({ action: "approve_draft", messageId: old.id });
    check("a draft from before it is not sent, and the reason is given", no.status === 409 && sent.length === 0 && /asked not to be contacted/.test(no.error) && await status(old.id) === "held_for_review", JSON.stringify(no));
    check("nor is a new reply", (await act({ action: "reply", conversationId: b.convo.id, body: "Just checking in" })).status === 409 && sent.length === 0);
    b = await says(b, "Is my booking still on Friday?");
    check("if they write again, a person can answer", (await act({ action: "reply", conversationId: b.convo.id, body: "Yes, 9am" })).status === 200 && sent.length === 1);
    sent.length = 0;
    check("… but the old draft still can't go", (await act({ action: "approve_draft", messageId: old.id })).status === 409 && sent.length === 0);
    await says(b, "START");
    check("after START it can", (await act({ action: "approve_draft", messageId: old.id })).status === 200 && sent.length === 1);
    sent.length = 0;
    const listed = await thread({ doNotContact: true });
    check("someone on the do-not-contact list with no STOP on record is left alone", (await act({ action: "reply", conversationId: listed.convo.id, body: "Hi" })).status === 409 && sent.length === 0);

    console.log("\nHeld for want of consent");
    for (const [channel, reason, grant] of [
      ["sms", "no written SMS consent on file (TCPA/CASL)", { smsConsent: true }], ["email", "no email consent on file (CASL/PECR)", { emailConsent: true }],
    ] as const) {
      const c = await thread({}, channel), m = await draft(c, reason); sent.length = 0;
      const refused = await act({ action: "approve_draft", messageId: m.id });
      const rows = await db.query.messages.findMany({ where: eq(messages.conversationId, c.convo.id) });
      check(`${channel}: approving doesn't stand in for consent`, refused.status === 409 && sent.length === 0 && /consent/.test(refused.error) && rows.length === 1, JSON.stringify(refused));
      await db.update(contacts).set(grant).where(eq(contacts.id, c.contact.id));
      check(`${channel}: once they agree, it can go`, (await act({ action: "approve_draft", messageId: m.id })).status === 200 && sent.length === 1);
    }

    console.log("\nSomeone who only filled in a form");
    const form = async (email: boolean) => {
      const t = await thread({}, email ? "email" : "sms");
      await db.insert(messages).values({ tenantId: tenant.id, conversationId: t.convo.id, direction: "inbound", channel: t.channel, authorType: "contact", body: "Quote please", status: "received", meta: { businessInitiated: true } });
      sent.length = 0;
      return t;
    };
    const lead = await form(false);
    const [priced] = await db.insert(messages).values({ tenantId: tenant.id, conversationId: lead.convo.id, direction: "outbound", channel: "sms", authorType: "ai", body: "It's $5", status: "held_for_review", meta: { holdReason: "guardrail: quoted $5 below price floor", initiated: true, transactional: false } }).returning();
    const unasked = await act({ action: "approve_draft", messageId: priced.id });
    check("a first text held for its price still needs their consent", unasked.status === 409 && /consent/.test(unasked.error) && sent.length === 0 && await status(priced.id) === "held_for_review", JSON.stringify(unasked));
    const typed = await act({ action: "reply", conversationId: lead.convo.id, body: "Hi" });
    check("and so does one a person types", typed.status === 409 && /consent/.test(typed.error) && sent.length === 0, JSON.stringify(typed));
    await db.insert(messages).values({ tenantId: tenant.id, conversationId: lead.convo.id, direction: "inbound", channel: "sms", authorType: "contact", body: "Any news?", status: "received" });
    check("once they text us, a person can answer", (await act({ action: "reply", conversationId: lead.convo.id, body: "Hi" })).status === 200 && sent.length === 1);
    const mailed = await form(true);
    check("an email answering their form can go", (await act({ action: "reply", conversationId: mailed.convo.id, body: "Hi" })).status === 200 && sent.length === 1);

    console.log("\nWhen it fails");
    down = true;
    const d = await thread(), lost = await draft(d);
    check("a failed send isn't shown as sent, and the draft stays", (await act({ action: "approve_draft", messageId: lost.id })).status === 502 && await status(lost.id) === "held_for_review");
    check("a failed reply says so", (await act({ action: "reply", conversationId: d.convo.id, body: "Hi" })).status === 502);
    down = false; sent.length = 0;
    check("and it can be tried again", (await act({ action: "approve_draft", messageId: lost.id })).status === 200 && sent.length === 1);

    console.log("\nWho needs a person");
    const [shop, next] = await Promise.all(["need", "next"].map(async (x) => (await db.insert(tenants).values({ name: x, slug: `${slug}-${x}`, country: "US" }).returning())[0]));
    extra.push(shop.id, next.id);
    const ago = (m: number) => new Date(Date.now() - m * 60_000);
    const open = async (name: string, o: { owner?: string; paused?: boolean; dnc?: boolean; handed?: number; turns: [who: "contact" | "ai" | "human", minutes: number, status?: "sent" | "failed" | "held_for_review", meta?: Record<string, unknown>][] }) => {
      const tenantId = o.owner ?? shop.id;
      const [c] = await db.insert(contacts).values({ tenantId, displayName: name, primaryPhone: `+1617555${4000 + ++n}`, doNotContact: o.dnc ?? false }).returning();
      const [v] = await db.insert(conversations).values({ tenantId, contactId: c.id, channel: "sms", aiPaused: o.paused ?? true }).returning();
      for (const [who, m, st, meta] of o.turns) await db.insert(messages).values({ tenantId, conversationId: v.id, channel: "sms", direction: who === "contact" ? "inbound" : "outbound", authorType: who, body: who, status: who === "contact" ? "received" : st ?? "sent", meta: meta ?? {}, createdAt: ago(m) });
      if (o.handed != null) await db.insert(events).values({ tenantId, type: "escalated_to_human", conversationId: v.id, contactId: c.id, payload: { reason: "safety: gas smell" }, createdAt: ago(o.handed) });
      return v.id;
    };
    await open("handed over", { handed: 9, turns: [["contact", 10], ["ai", 9]] });
    await open("answered since", { handed: 9, turns: [["contact", 10], ["human", 5]] });
    await open("answer failed", { handed: 9, turns: [["contact", 10], ["human", 5, "failed"]] });
    await open("wrote back", { turns: [["human", 10], ["contact", 5]] });
    await open("with the assistant", { paused: false, handed: 9, turns: [["contact", 10]] });
    await open("said STOP", { dnc: true, handed: 20, turns: [["contact", 10], ["ai", 9]] });
    await open("STOP, then wrote", { dnc: true, turns: [["ai", 9], ["contact", 5]] });
    await open("held", { paused: false, turns: [["contact", 10], ["ai", 9, "held_for_review", { holdReason: "x" }]] });
    await open("already spoken", { paused: false, turns: [["ai", 9, "held_for_review", { alreadySpoken: true }]] });
    const other = await open("somebody else's", { owner: next.id, handed: 9, turns: [["contact", 10]] });
    const need = await whoNeedsYou(shop.id);
    const names = need.people.map((p) => p.name).sort().join();
    check("handed over, written back or a failed answer: waiting; answered or opted out: not", names === "STOP, then wrote,answer failed,handed over,wrote back", names);
    check("a held reply is listed, one already said on a call is not", need.held.map((h) => h.name).join() === "held");
    const box = (await getInbox(shop.slug, other, "waiting"))!;
    check("the inbox lists the same people, and never opens another business's conversation", box.list.length === 5 && !box.chosen && box.open?.contact.tenantId === shop.id, `${box.list.length}`);
    check("reasons are in plain words", whyHandedOver("safety: gas smell") === "May be in danger: gas smell." && whyHandedOver("undefined") === "The assistant couldn't help them." &&
      whyHeld("quoted $50 below price floor 90; unauthorised promise: x") === "It quotes $50, which is outside your price range. It makes a promise only you can make." && !/[_{]|TCPA/.test(whyHeld("no written SMS consent on file (TCPA/CASL)")));
  } finally {
    for (const id of extra) await db.delete(tenants).where(eq(tenants.id, id));
    await db.delete(tenants).where(eq(tenants.id, tenant.id));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
