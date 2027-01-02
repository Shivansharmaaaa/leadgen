import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, knowledgeFacts, leads, messages, conversations, events } from "@/server/db";
import { BOOKING_INTENT, FAULT } from "./scheduling";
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
 * It is deliberately conservative: a service is only written down when the
 * words clearly name one. A caller who describes a fault or asks for a time
 * without naming one is still a lead, with the service left blank.
 */

/** For a business that hasn't listed its services, or a caller who uses other words for them. */
const SERVICE_PATTERNS: [RegExp, string][] = [
  [/\b(?:water heater|hot water (?:tank|heater))\b|\bno hot water\b/i, "Water heater repair"],
  [/\b(a\/?c|air con(?:ditioning)?|cooling|not cooling|blowing warm|warm air)\b/i, "AC repair"],
  [/\b(furnace|heater|heating|no heat|boiler|radiator)\b/i, "Furnace repair"],
  [/\b(heat ?pump|mini ?split)\b/i, "Heat pump service"],
  [/\b(duct|ventilation|air quality|vents?)\b/i, "Ductwork"],
  [/\b(install|replace(?:ment)?|new system|new unit)\b/i, "System replacement"],
  [/\b(maintenance|tune[- ]?up|service plan|annual|inspection)\b/i, "Maintenance"],
  [/\b(thermostat)\b/i, "Thermostat"],
  [/\b(?:drains?|sewer|clogg?ed|unclog)\b|\bblocked (?:sink|toilet|pipe)\b/i, "Drain cleaning"],
  [/\b(?:toilets?|faucets?|taps?|sinks?|showers?|plumb(?:er|ing)|(?:burst|frozen|leaking|broken) pipes?)\b/i, "Plumbing repair"],
  [/\b(?:breakers?|fuse ?box|outlets?|sockets?|wiring|electric(?:ian|al|s)|power (?:is )?out)\b/i, "Electrical repair"],
  [/\b(?:roof|shingles|gutters?)\b/i, "Roof repair"],
  [/\bleak(?:s|ing|y)?\b/i, "Leak repair"],
];

/** Words in a service's name that say what is done, not what it is done to. */
const DOING = new Set("repair repairs service services servicing installation install replacement replace cleaning detection maintenance inspection application applications and or the a of for with work".split(" "));
const fold = (x: string) => x.toLowerCase().replace(/a\/c/g, "ac").split(/[^a-z0-9]+/).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/ies$/, "y").replace(/([^s])s$/, "$1") : w));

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
  [/\b(emergency|urgent|asap|right away|today|no heat|freezing|flooding|baby|elderly|immediately)\b/i, "emergency"],
  [/\b(this week|tomorrow|soon|couple of days|few days)\b/i, "this_week"],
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

  const transcript = msgs
    .filter((m) => m.direction === "inbound")
    .map((m) => m.body)
    .join(" ");
  if (!transcript.trim()) return { created: false };

  const facts = await db.query.knowledgeFacts.findMany({
    where: and(eq(knowledgeFacts.tenantId, convo.tenantId), inArray(knowledgeFacts.category, ["services", "pricing"])),
  });
  const offered = facts.flatMap((f) => (f.category === "pricing" ? [f.key] : f.key === "Offered" ? f.value.split(/[,;]/) : [])).map((x) => x.trim()).filter(Boolean);
  const service = offeredService(transcript, offered) ?? SERVICE_PATTERNS.find(([re]) => re.test(transcript))?.[1];
  if (!service && !FAULT.test(transcript) && !BOOKING_INTENT.test(transcript)) return { created: false };

  const urgency = URGENCY_PATTERNS.find(([re]) => re.test(transcript))?.[1] ?? "this_month";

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
