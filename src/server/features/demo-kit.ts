import { createHash, randomBytes } from "node:crypto";
import { and, count, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, conversations, knowledgeFacts, messages, tenants, type BusinessHours, type TenantSettings } from "@/server/db";
import { chatTurn, MAX_MESSAGE_CHARS, validSession, type ChatMessage } from "./webchat";
import { SPOKEN_TIME } from "@/server/voice/delivery";
import { crisisReply, handoffReply, safetyReply } from "@/server/core/guardrails";
import { COUNTRIES, validateSetup, type SetupErrors } from "./onboarding";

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
 *   vertical "demo"      → its leads never train the scoring models real clients share
 * Opening hours are therefore a fact it can state, not times it can offer.
 * jobs/schedule.ts skips demos, so the worker has nothing to do for them.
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
      country: p.country, timezone: p.timezone, vertical: "demo", settings,
    }).returning({ id: tenants.id });
    const fact = (category: string, key: string, value: string) => ({ tenantId: tenant.id, category, key, value });
    await tx.insert(knowledgeFacts).values([
      fact("demo", "This is a demonstration", "Nobody at the business sees this chat, and nothing can be booked, sent or passed on. " +
        "Never say that something has been, and never offer a day or time. If asked to book, say that in real use you would offer times from the business's calendar. " +
        "Do not ask for a name, phone number, email or address. " +
        "The facts listed here are all you know about the business: never state a licence, guarantee, review, discount, address, phone number or length of time in business."),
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

/* ── What the assistant may state as fact ──────────────────────────────── */

const WEEKDAY = new RegExp(`\\b(${DAYS.join("|")})s?\\b`, "gi");
const ABOUT_HOURS = /\b(?:open|opens|opening|close|closes|closed|hours)\b/i;
const NOT_OPEN = /\b(?:closed|not|aren't|isn't|don't)\b/i;
const TIME_RANGE = /\d\s*(?:[ap]\.?m\.?)?\s*(?:-|–|—|to|until|till)\s*\d/i;
const ALWAYS_OPEN = /\b24\s?\/\s?7\b|\bopen 24 hours\b|\b24[- ]hour\b|\baround the clock\b/i;
const BOOKED = /\b(?:i've|i have|we've|we have|you're|you are|that's|it's|(?:appointment|booking|visit) is)\b[^.?!]{0,25}\b(?:booked|scheduled|confirmed|got you down|all set for)\b|\bgot you down for\b|\ball set for\b/i;
const OFFER = /\b(?:book|slot|appointment|available|how about|come (?:out|by|over|round)|(?:fit|get|squeeze) you in|see you|schedule)\b/i;
const DAY_OFFER = new RegExp(String.raw`\b(?:how about|would|see you|(?:can|could) (?:i|we|someone)|(?:i|we|someone) (?:can|could|will)(?!')|(?:i|we)'ll)\b[^.?!]{0,60}\b(?:today|tomorrow|${DAYS.join("|")})\b`, "i");
const AMOUNT = /[$£€]\s?(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s?(?:dollars|bucks|pounds|quid|euros|usd|cad|gbp)\b/gi;
const AMOUNT_IN_WORDS = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|[a-z]+ty-[a-z]+)\s+(?:dollars|bucks|pounds|quid|euros)\b/i;
const FREE = /\bfree\s+(?:\w+\s+)?(?:estimates?|quotes?|quotations?|consultations?|inspections?|visits?|call-?outs?|diagnos\w+|assessments?)\b/i;
const PHONE_NUMBER = /\+?\d[\d\s().-]{5,}\d/g;
/** Words that read as if somebody will be in touch, or has been told. */
const CONTACT = /\b(?:call|text|email|message|ring|contact|phone|get back to|reach out to|follow up with|be in touch with)\s+you\b|\bbe in touch\b|\b(?:i've|i have|i'll|i will|we've|we have|we'll|we will)\b[^.?!]{0,30}\b(?:sent|send|pass|passed|told|notified|notify|alerted|alert|forwarded|forward|let)\b/i;

const sentences = (s: string) => s.split(/(?<=[.!?])\s+|\n+/);
const amountsIn = (s: string) => [...s.matchAll(AMOUNT)].map((m) => Number((m[1] ?? m[2]).replace(/,/g, "")));

type Published = {
  /** Every service, lower case, with the amounts published for it. */
  services: Map<string, number[]>;
  free: boolean;
  days: Set<string>;
  /** Opening and closing times, in minutes. */
  times: Set<number>;
  hours: string | null;
  alwaysOpen: boolean;
};

async function published(tenantId: string): Promise<Published> {
  const facts = await db.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, tenantId) });
  const value = (category: string) => facts.find((f) => f.category === category)?.value ?? "";
  const pricing = facts.filter((f) => f.category === "pricing");
  const services = new Map<string, number[]>(value("services").toLowerCase().split(", ").map((name) => [name, []]));
  for (const f of pricing) services.set(f.key.toLowerCase(), amountsIn(f.value));
  const hours = value("hours");
  return {
    services, hours: hours || null,
    free: pricing.some((f) => /\bfree\b/i.test(f.value)) || FREE.test(value("services")),
    days: new Set((hours.match(WEEKDAY) ?? []).map((d) => d.toLowerCase())),
    times: new Set([...hours.matchAll(/(\d\d):(\d\d)/g)].map((m) => Number(m[1]) * 60 + Number(m[2]))),
    alwaysOpen: ALWAYS_OPEN.test(value("services")),
  };
}

/** Is every clock time in this sentence a published opening or closing time? */
function timesPublished(s: string, known: Published): boolean {
  const found = [...s.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s?(?:([ap])\.?m\b)?/gi)].filter((m) => m[2] || m[3]);
  return found.length > 0 && found.every((m) => {
    const h = Number(m[1]), min = Number(m[2] ?? 0);
    const reading = (pm: boolean) => ((h % 12) + (pm ? 12 : 0)) * 60 + min;
    return m[3] ? known.times.has(reading(m[3].toLowerCase() === "p")) : known.times.has(h * 60 + min) || (h < 12 && known.times.has(reading(true)));
  });
}

/**
 * What the reply states that the business never published, if anything. By
 * rule, not by prompt: Gate 2 passes a real price quoted for the wrong
 * service, and any time once check_availability has been called, even though
 * here it always fails, and a local model offered two times after that.
 */
function invented(reply: string, question: string, known: Published): "time" | "hours" | "price" | "phone" | null {
  if (BOOKED.test(reply)) return "time";
  const named = (s: string) => [...known.services.keys()].filter((n) => n && s.toLowerCase().includes(n));
  for (const s of sentences(reply)) {
    const aboutHours = ABOUT_HOURS.test(s) || (ABOUT_HOURS.test(question) && TIME_RANGE.test(s));
    if (SPOKEN_TIME.test(s)) {
      if (!aboutHours || (OFFER.test(s) && !ABOUT_HOURS.test(question))) return ABOUT_HOURS.test(question) ? "hours" : "time";
      if (!timesPublished(s, known)) return "hours";
    }
    if (ALWAYS_OPEN.test(s) && !known.alwaysOpen) return "hours";
    if (/\bopen\b/i.test(s) && !NOT_OPEN.test(s) && (s.match(WEEKDAY) ?? []).some((d) => !known.days.has(d.toLowerCase().replace(/s$/, "")))) return "hours";
    if (!aboutHours && DAY_OFFER.test(s)) return "time";

    if (AMOUNT_IN_WORDS.test(s) || (FREE.test(s) && !known.free)) return "price";
    const about = named(s).length ? named(s) : named(question);
    const allowed = (about.length ? about : [...known.services.keys()]).flatMap((n) => known.services.get(n) ?? []);
    if (amountsIn(s).some((a) => !allowed.includes(a))) return "price";
  }
  const digits = (s: string) => s.replace(/\D/g, "");
  const numbers = (reply.replace(/\b\d{4}-\d{2}-\d{2}\b/g, "").match(PHONE_NUMBER) ?? []).map(digits).filter((d) => d.length >= 7);
  // Reading the visitor's own number back is not inventing one.
  return numbers.some((d) => !digits(question).includes(d)) ? "phone" : null;
}

function honestReply(kind: NonNullable<ReturnType<typeof invented>>, business: string, known: Published): string {
  switch (kind) {
    case "time": return `I can't offer or book times in this demo. In real use I'd offer open times from ${business}'s own calendar.`;
    case "hours": return known.hours
      ? `The opening hours I have for ${business} are: ${known.hours}.`
      : `I don't have confirmed opening hours for ${business} in this demo, so I won't guess.`;
    case "price": return `I don't have a confirmed price for that in this demo, so I won't guess. In real use the ${business} team would confirm it.`;
    case "phone": return `I don't have a confirmed phone number for ${business} in this demo, so I won't guess.`;
  }
}

/** The reply, with anything untrue in a demo taken out. */
async function demoWords(body: string, question: string, demo: Tenant): Promise<string> {
  const business = demo.settings.businessName!;
  // Someone may really smell gas: keep what to do, and drop the promise that help is on its way.
  if (body === safetyReply(business, demo.country)) return body.replace(/\s*I'm alerting the [\s\S]*$/, "");
  if (body === crisisReply(demo.country)) return body;
  if (body === handoffReply(business)) return `In real use I'd pass this to a member of the ${business} team, and stop answering so they can take over.`;
  const known = await published(demo.id);
  const kind = invented(body, question, known);
  return kind ? honestReply(kind, business, known) : body;
}

export type DemoReply = { ok: true; reply: ChatMessage | null; note?: string } | { ok: false; status: 400 | 404 | 429; error: string };

export async function demoTurn(args: { token?: unknown; sessionId?: unknown; text?: unknown }): Promise<DemoReply> {
  const text = typeof args.text === "string" ? args.text.replaceAll("\0", "").trim() : ""; // Postgres text can't hold a NUL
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
  if (turn.reply) {
    const body = await demoWords(turn.reply.body, text, demo);
    if (body !== turn.reply.body) {
      turn.reply.body = body;
      // Stored too, or the next answer would build on what was made up.
      await db.update(messages).set({ body }).where(eq(messages.id, turn.reply.id));
    }
  }
  if (!turn.reply) {
    // Gate 2 held it for a person, and here there is none. A made-up price still gets its honest answer.
    const [last] = await db.select({ id: messages.id, body: messages.body, direction: messages.direction, status: messages.status, createdAt: messages.createdAt })
      .from(messages).innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(thisVisit).orderBy(desc(messages.createdAt)).limit(1);
    if (last?.direction === "outbound" && last.status === "held_for_review") {
      const known = await published(demo.id);
      if (invented(last.body, text, known) === "price") {
        const body = honestReply("price", demo.settings.businessName!, known);
        await db.update(messages).set({ body, status: "sent" }).where(eq(messages.id, last.id));
        turn.reply = { id: last.id, body, from: "assistant", at: last.createdAt.toISOString() };
      }
    }
  }
  // A handover stops the AI until a person steps in, and here nobody will.
  const handedOver = await db.update(conversations).set({ aiPaused: false })
    .where(and(thisVisit, eq(conversations.aiPaused, true))).returning({ id: conversations.id });
  const note = handedOver.length
    ? "This is a demo: nobody has been alerted and nobody will call back. In real use, the business's team would be told. If you have a real emergency, call your local emergency number now."
    : !turn.reply ? "The assistant didn't answer that one. In real use it would wait for a person on the team. Nobody is watching this demo, so try asking another way."
    : CONTACT.test(turn.reply.body) ? "This is a demo: nothing has been sent or passed on, and nobody will contact you." : undefined;
  return { ok: true, reply: turn.reply, note };
}
