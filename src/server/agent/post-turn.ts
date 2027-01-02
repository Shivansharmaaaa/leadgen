import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, knowledgeFacts, leads, messages, conversations, events } from "@/server/db";
import { BOOKING_INTENT, FAULT, isUrgent } from "./scheduling";
import { extractName } from "@/server/core/extract";
import { screenInbound } from "@/server/core/guardrails";
import { isSmallTalk, screenScope } from "@/server/core/scope";
import { normalizeService } from "@/server/learning/features";
import { extractFeaturesForLead } from "@/server/learning/features";

/**
 * Lead qualification after the caller has already been answered.
 *
 * On a spoken channel the agent must not pay a generation round-trip for
 * bookkeeping the caller never hears. The signals that matter — what service,
 * how urgent — are reliably recoverable from the transcript with keywords, so
 * this runs once the turn is over and costs nothing on the critical path.
 *
 * Anyone who rings about something is a lead. Waiting for a known service, a
 * fault or a time phrase lost 17 of 18 ordinary enquiries outside the trades:
 * "can I book a haircut for Saturday?". The service is only written down in
 * the business's own words, and left blank otherwise: a fixed list of repairs
 * called a dental crown "System replacement".
 */

/** Calls that are about something else entirely. */
const NOT_A_CUSTOMER = /\bwrong number\b|\b(?:seo|search engine|google (?:listing|ranking)|business (?:loan|funding)|merchant services|extended warranty)\b|\b(?:are you|you) hiring\b|\bjob (?:application|vacancy|opening)\b|\bspeak to the (?:business )?owner\b/i;
/** Questions anyone might ask, which say nothing about what they want. */
const ONLY_ASKING = /\b(?:opening hours|(?:what|which) hours|what time do you (?:open|close)|(?:are|when are) you open|what'?s your (?:address|email|number)|where are you (?:based|located))\b/i;

/** What is left of "Hi, this is Sam, my number is …" without the name. */
const INTRODUCING = new Set("hi hello yes yeah so um it's it is this i'm i am my the name name's number phone here speaking calling and from".split(" "));

/** Is this about something they want, whatever the trade? */
function isEnquiry(said: string): boolean {
  if (isSmallTalk(said) || ONLY_ASKING.test(said) || screenInbound(said, {}).disclose || !screenScope(said, "").inScope) return false;
  const name = extractName(said);
  const rest = name ? name.split(" ").reduce((t, w) => t.replace(new RegExp(w, "i"), " "), said) : said;
  return (rest.toLowerCase().match(/[\p{L}']+/gu) ?? []).some((w) => !INTRODUCING.has(w));
}

/** "groom my dog" is "Dog grooming", and "teeth whitened" is "Teeth whitening". */
const stem = (w: string) => (w.length > 5 ? w.replace(/(?:ing|ed)$/, "") : w);
/** Words in a service's name that say what is done, not what it is done to. */
const DOING = new Set("repair repairs service services servicing installation install replacement replace cleaning detection maintenance inspection application applications and or the a of for with work".split(" ").map((w) => stem(w)));
const fold = (x: string) => x.toLowerCase().replace(/a\/c/g, "ac").split(/[^a-z0-9]+/).filter(Boolean).map((w) => stem(w.length > 3 ? w.replace(/ies$/, "y").replace(/([^s])s$/, "$1") : w));

/**
 * The service as this business calls it, whatever its trade. Every word for the
 * thing itself has to be heard: "water heater installation" needs "water
 * heater". The most specific name wins, then the one whose action was named too.
 */
export function offeredService(transcript: string, offered: string[]): string | null {
  const heard = new Set(fold(transcript));
  const hits = offered.flatMap((name) => {
    const words = fold(name.replace(/\([^)]*\)/g, "")), thing = words.filter((w) => !DOING.has(w));
    return thing.length && thing.every((w) => heard.has(w)) ? [{ name, size: thing.length, action: words.filter((w) => DOING.has(w) && heard.has(w)).length }] : [];
  });
  return hits.sort((a, b) => b.size - a.size || b.action - a.action)[0]?.name ?? null;
}

const URGENCY_PATTERNS: [RegExp, string][] = [
  [/\b(today|tonight|this week|tomorrow|soon|couple of days|few days)\b/i, "this_week"],
  [/\b(this month|next week|sometime|when you can)\b/i, "this_month"],
  [/\b(just (?:looking|curious|researching)|quote|estimate|pricing|thinking about|shopping)\b/i, "researching"],
];

export async function qualifyFromTranscript(conversationId: string): Promise<{
  created: boolean; service?: string; urgency?: string; score?: number;
}> {
  const convo = await db.query.conversations.findFirst({
    where: eq(conversations.id, conversationId),
  });
  if (!convo) return { created: false };

  const msgs = await db.query.messages.findMany({
    where: eq(messages.conversationId, conversationId),
    orderBy: asc(messages.createdAt),
  });

  const said = msgs.filter((m) => m.direction === "inbound").map((m) => m.body);
  const transcript = said.join(" ");
  if (!transcript.trim()) return { created: false };

  const facts = await db.query.knowledgeFacts.findMany({
    where: and(eq(knowledgeFacts.tenantId, convo.tenantId), inArray(knowledgeFacts.category, ["services", "pricing"])),
  });
  const offered = facts.flatMap((f) => (f.category === "pricing" ? [f.key] : f.key === "Offered" ? f.value.split(/[,;]/) : [])).map((x) => x.trim()).filter(Boolean);
  const service = offeredService(transcript, offered) ?? undefined;
  if (!service && (NOT_A_CUSTOMER.test(transcript) || !said.some((x) => FAULT.test(x) || BOOKING_INTENT.test(x) || isEnquiry(x)))) return { created: false };

  const urgency = said.some(isUrgent) ? "emergency" : URGENCY_PATTERNS.find(([re]) => re.test(transcript))?.[1] ?? "this_month";

  // Score from signals that are known to matter, bounded and explainable.
  let score = 40;
  if (urgency === "emergency") score += 35;
  else if (urgency === "this_week") score += 20;
  else if (urgency === "researching") score -= 20;
  if (/\b(book|schedule|appointment|come out|send someone)\b/i.test(transcript)) score += 15;
  if (msgs.filter((m) => m.direction === "inbound").length >= 3) score += 10;
  score = Math.max(0, Math.min(100, score));

  const existing = await db.query.leads.findFirst({
    where: and(eq(leads.tenantId, convo.tenantId), eq(leads.conversationId, conversationId)),
  });

  const values = {
    service,
    urgency,
    intent: transcript.slice(0, 200),
    score,
    status: "qualified" as const,
    summary: `Captured from a ${convo.channel} conversation.`,
    updatedAt: new Date(),
  };

  if (existing) {
    // Booked, won and lost were decided by a booking or a person. More talk doesn't undo them.
    const settled = !["new", "qualified", "unqualified"].includes(existing.status);
    await db.update(leads).set({ ...values, service: service ?? existing.service, status: settled ? existing.status : values.status }).where(eq(leads.id, existing.id));
    void extractFeaturesForLead(existing.id).catch(() => {});
    return { created: false, service, urgency, score };
  }

  const [lead] = await db.insert(leads).values({
    ...values,
    tenantId: convo.tenantId,
    contactId: convo.contactId,
    conversationId,
    sourceChannel: convo.channel,
  }).returning();

  await db.insert(events).values({
    tenantId: convo.tenantId,
    type: "lead_qualified",
    conversationId,
    contactId: convo.contactId,
    payload: { leadId: lead.id, service, urgency, score, source: "post_turn_heuristic" },
  });

  void extractFeaturesForLead(lead.id).catch(() => {});
  return { created: true, service, urgency, score };
}
