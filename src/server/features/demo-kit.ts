import { createHash, randomBytes } from "node:crypto";
import { and, count, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, conversations, knowledgeFacts, messages, tenants, type BusinessHours, type TenantSettings } from "@/server/db";
import { chatTurn, MAX_MESSAGE_CHARS, validSession, type ChatMessage } from "./webchat";
import { SPOKEN_TIME } from "@/server/voice/delivery";
import { COUNTRIES, TRADES, validateSetup, type SetupErrors } from "./onboarding";

/**
 * A private demo for one prospect: the agent answering as their business,
 * from facts they publish, behind a link the founder sends by hand.
 *
 * Each demo is its own tenant, marked by settings.demo, and is built so there
 * is nobody to contact and nothing to book:
 *   no staff             → alerts and the morning summary have no recipient
 *   no channel accounts  → no number, inbox or page routes to it
 *   no webhooks or intakeKey → nothing is posted out, no form leads come in
 *   no location row      → the calendar has no hours, so book_appointment
 *                          refuses every time and no reminder is ever queued
 * Opening hours are therefore a fact it can state, not times it can offer.
 */

export const DEMO_DAYS = 14;
export const TURNS_PER_VISIT = 15;
export const TURNS_PER_DEMO = 150;

type Demo = {
  /** SHA-256 of the link's token. Null once the link is turned off. */
  tokenHash: string | null;
  expiresAt: string;
  opens: number;
  turns: number;
  questions: string[];
};
type Tenant = typeof tenants.$inferSelect;
const demoOf = (t: Tenant) => (t.settings as TenantSettings & { demo: Demo }).demo;
const isDemo = sql`${tenants.settings}->'demo' is not null`;

const DemoSchema = z.object({
  hours: z.array(z.unknown()),
  serviceArea: z.string(),
  services: z.array(z.object({ name: z.string(), price: z.string(), priceConfirmed: z.boolean() })).max(60),
  confirmed: z.boolean(),
});
export type DemoInput = {
  name: string; trade: string; country: string; timezone: string;
  hours: BusinessHours[]; serviceArea: string;
  services: { name: string; price: string; priceConfirmed: boolean }[];
  confirmed: boolean;
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const freshLink = () => {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hash(token), expiresAt: new Date(Date.now() + DEMO_DAYS * 86400_000).toISOString() };
};

export type Link = { token: string; expiresAt: string };

export async function createDemo(raw: unknown): Promise<({ ok: true; id: string } & Link) | { ok: false; errors: SetupErrors }> {
  const parsed = DemoSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: { form: "That doesn't look right." } };
  const input = parsed.data;
  // The same rules as /setup. What a demo may leave out, or never has, gets a
  // stand-in to pass them, and none of the stand-ins are saved.
  const v = validateSetup({
    ...(raw as DemoInput), agentName: "Alex",
    services: input.services.map((s) => ({ name: s.name, price: s.priceConfirmed ? s.price : "" })),
    hours: input.hours.length ? input.hours : [{ day: 1, open: "09:00", close: "17:00" }],
    serviceArea: input.serviceArea.trim() || "unknown",
    contact: { name: "Nobody", email: "nobody@example.com", phone: "+12025550100" }, onCall: null,
  });
  if (!v.ok) return v;
  if (!input.confirmed) return { ok: false, errors: { confirmed: "Tick the box once you've checked these against what the business publishes." } };

  const p = v.plan;
  const priced = p.services.find((s) => s.price);
  const questions = [
    `How much is ${(priced ?? p.services[0]).name}?`,
    ...p.services.filter((s) => s !== (priced ?? p.services[0])).slice(0, 1).map((s) => `Can you help with ${s.name}?`),
    ...(input.hours.length ? ["When are you open?"] : []),
    `I need ${p.services.at(-1)!.name} this week. What happens next?`,
    "Are you a real person?",
  ].slice(0, 4);
  const { token, tokenHash, expiresAt } = freshLink();
  const demo: Demo = { tokenHash, expiresAt, opens: 0, turns: 0, questions };
  const settings: TenantSettings & { demo: Demo } = {
    businessName: p.name, agentName: p.agentName, tone: "warm", currency: COUNTRIES[p.country].currency,
    priceFloor: p.priceFloor, priceCeiling: p.priceCeiling, demo,
  };

  const id = await db.transaction(async (tx) => {
    const [tenant] = await tx.insert(tenants).values({
      // /api/chat answers for any slug, so this one must not be guessable.
      name: `Demo: ${p.name}`, slug: `demo-${randomBytes(16).toString("hex")}`,
      country: p.country, timezone: p.timezone, vertical: TRADES[p.trade].vertical, settings,
    }).returning({ id: tenants.id });
    const fact = (category: string, key: string, value: string) => ({ tenantId: tenant.id, category, key, value });
    await tx.insert(knowledgeFacts).values([
      fact("demo", "This is a demonstration", "Nobody at the business sees this chat, and nothing can be booked, sent or passed on. " +
        "Never say that something has been, and never offer a day or time. If asked to book, say that in real use you would offer times from the business's calendar. " +
        "Do not ask for a name, phone number, email or address."),
      fact("services", "Offered", p.services.map((s) => s.name).join(", ")),
      ...p.services.filter((s) => s.price).map((s) => fact("pricing", s.name, s.price)),
      ...(input.hours.length ? [fact("hours", "Opening hours", p.hours.map((h) => `${DAYS[h.day]} ${h.open}-${h.close}`).join(", "))] : []),
      ...(input.serviceArea.trim() ? [fact("area", "Service area", p.serviceArea.join(", "))] : []),
    ]);
    return tenant.id;
  });
  return { ok: true, id, token, expiresAt };
}

const one = (id: string) => and(eq(tenants.id, z.string().uuid().parse(id)), isDemo);
/** One statement, so it can't undo a turn or an open counted at the same moment. */
const patch = (fields: Partial<Demo>) =>
  ({ settings: sql`jsonb_set(${tenants.settings}, '{demo}', ${tenants.settings}->'demo' || ${JSON.stringify(fields)}::jsonb)` });
const increment = (field: "opens" | "turns") => {
  const path = sql.raw(`'{demo,${field}}'`);
  return { settings: sql`jsonb_set(${tenants.settings}, ${path}, to_jsonb((${tenants.settings}#>>${path})::int + 1))` };
};

export async function listDemos() {
  const rows = await db.query.tenants.findMany({ where: isDemo, orderBy: desc(tenants.createdAt) });
  return rows.map((t) => {
    const d = demoOf(t);
    const status: "on" | "off" | "expired" = !d.tokenHash ? "off" : new Date(d.expiresAt) <= new Date() ? "expired" : "on";
    return { id: t.id, business: t.settings.businessName ?? t.name, status, expiresAt: d.expiresAt, opens: d.opens, turns: d.turns };
  });
}

/** Only a hash of the old link is kept, so showing a link again means replacing it. */
export async function renewLink(id: string): Promise<Link | null> {
  const { token, tokenHash, expiresAt } = freshLink();
  const changed = await db.update(tenants).set(patch({ tokenHash, expiresAt })).where(one(id)).returning({ id: tenants.id });
  return changed.length ? { token, expiresAt } : null;
}

export async function revokeLink(id: string): Promise<void> {
  await db.update(tenants).set(patch({ tokenHash: null })).where(one(id));
}

/** Every table hangs off the tenant with a cascade, so this takes the chats, contacts and facts too. */
export async function deleteDemo(id: string): Promise<boolean> {
  return (await db.delete(tenants).where(one(id)).returning({ id: tenants.id })).length > 0;
}

/** The demo behind a link, or null: a wrong, expired or turned-off link all look the same. */
async function demoByToken(token: unknown): Promise<Tenant | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const t = await db.query.tenants.findFirst({ where: sql`${tenants.settings}#>>'{demo,tokenHash}' = ${hash(token)}` });
  return t && new Date(demoOf(t).expiresAt) > new Date() ? t : null;
}

export async function openDemo(token: string) {
  const t = await demoByToken(token);
  if (!t) return null;
  await db.update(tenants).set(increment("opens")).where(eq(tenants.id, t.id));
  return { business: t.settings.businessName!, agent: t.settings.agentName!, questions: demoOf(t).questions };
}

const ABOUT_HOURS = /\b(?:open|opens|close|closes|closed|hours)\b/i;
const BOOKED = /\b(?:i've|i have|we've|we have|you're|you are|that's|it's)\b[^.?!]{0,25}\b(?:booked|scheduled)\b/i;

/**
 * A time in a demo is either published opening hours or made up: there is no
 * calendar. Gate 2 lets times through once check_availability has been called,
 * even though here it always fails, and a local model offered two after that.
 */
function inventsTime(reply: string, question: string): boolean {
  return BOOKED.test(reply) || (!ABOUT_HOURS.test(question) &&
    reply.split(/(?<=[.!?])\s+/).some((s) => SPOKEN_TIME.test(s) && !ABOUT_HOURS.test(s)));
}

export type DemoReply = { ok: true; reply: ChatMessage | null; note?: string } | { ok: false; status: 400 | 404 | 429; error: string };

export async function demoTurn(args: { token?: unknown; sessionId?: unknown; text?: unknown }): Promise<DemoReply> {
  const text = typeof args.text === "string" ? args.text.trim() : "";
  if (!text || text.length > MAX_MESSAGE_CHARS) return { ok: false, status: 400, error: `Type a question of up to ${MAX_MESSAGE_CHARS} characters.` };
  if (!validSession(args.sessionId)) return { ok: false, status: 400, error: "Reload the page and try again." };
  const demo = await demoByToken(args.token);
  if (!demo) return { ok: false, status: 404, error: "This demo isn't available any more." };

  const thisVisit = and(eq(conversations.tenantId, demo.id), eq(conversations.externalThreadId, args.sessionId));
  const [{ n }] = await db.select({ n: count() }).from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id)).where(and(thisVisit, eq(messages.direction, "inbound")));
  if (n >= TURNS_PER_VISIT) return { ok: false, status: 429, error: "That's the end of this demo chat. Ask us for a full demo below." };
  // Checked and counted in one statement. A visitor can make up new sessions, so this is the limit that bounds the cost.
  const counted = await db.update(tenants).set(increment("turns"))
    .where(and(eq(tenants.id, demo.id), sql`(${tenants.settings}#>>'{demo,turns}')::int < ${TURNS_PER_DEMO}`)).returning({ id: tenants.id });
  if (!counted.length) return { ok: false, status: 429, error: "This demo has answered all the questions it can. Ask us for a full demo below." };

  const turn = await chatTurn({ tenantId: demo.id, sessionId: args.sessionId, text });
  if (turn.reply && inventsTime(turn.reply.body, text)) {
    turn.reply.body = `I can't offer or book times in this demo. In real use I'd offer open times from ${demo.settings.businessName}'s own calendar.`;
    // Stored too, or the next answer would build on the made-up times.
    await db.update(messages).set({ body: turn.reply.body }).where(eq(messages.id, turn.reply.id));
  }
  // A handover stops the AI until a person steps in, and here nobody will.
  const handedOver = await db.update(conversations).set({ aiPaused: false })
    .where(and(thisVisit, eq(conversations.aiPaused, true))).returning({ id: conversations.id });
  const note = handedOver.length
    ? "This is a demo: nobody has been alerted and nobody will call back. In real use, the business's team would be told. If you have a real emergency, call your local emergency number now."
    : !turn.reply ? "The assistant didn't answer that one. In real use it would wait for a person on the team. Nobody is watching this demo, so try asking another way." : undefined;
  return { ok: true, reply: turn.reply, note };
}
