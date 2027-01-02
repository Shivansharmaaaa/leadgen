import { and, asc, eq, gte, inArray, like, lt, max } from "drizzle-orm";
import {
  db, appointments, conversations, events, leads, locations, messages, outreachAssignments, tenants,
} from "@/server/db";
import { isOpen } from "@/server/features/staff-alerts";
import { measureLift, type LiftReport } from "@/server/learning/incrementality";

/**
 * What the AI won for one business, for the page an owner is handed.
 *
 * Stricter than the dashboard on purpose: a conversation counts once the AI
 * replied to someone who wrote or called, a booking only if the AI made it,
 * and test calls from /voice are left out. Every query filters by tenant id.
 */

/** Below this a 95% interval from measureLift isn't meaningful (one person held back reads as certainty). */
const MIN_PER_GROUP = 30, MIN_BOOKINGS = 5;

export type CampaignResult = LiftReport & { enoughData: boolean };

/** No page may say what a campaign added until this says there is enough to tell. */
export const judged = (r: LiftReport): CampaignResult => ({
  ...r,
  enoughData: r.treatmentN >= MIN_PER_GROUP && r.holdoutN >= MIN_PER_GROUP &&
    Math.round(r.treatmentRate * r.treatmentN + r.holdoutRate * r.holdoutN) >= MIN_BOOKINGS,
});

export async function getResults(tenantSlug: string, days = 30, now = new Date()) {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.slug, tenantSlug) });
  if (!tenant) return null;
  const since = new Date(now.getTime() - days * 86400_000);

  const [inbound, replied, testCalls, leadRows, evs, location, campaigns] = await Promise.all([
    db.select({ conversationId: messages.conversationId, at: messages.createdAt }).from(messages)
      .where(and(eq(messages.tenantId, tenant.id), eq(messages.direction, "inbound"),
        gte(messages.createdAt, since), lt(messages.createdAt, now)))
      .orderBy(asc(messages.createdAt)),
    db.selectDistinct({ conversationId: messages.conversationId }).from(messages)
      .where(and(eq(messages.tenantId, tenant.id), eq(messages.direction, "outbound"), eq(messages.authorType, "ai"),
        // Held and failed replies never reached anyone.
        inArray(messages.status, ["sent", "delivered", "read"]),
        gte(messages.createdAt, since), lt(messages.createdAt, now))),
    db.select({ id: conversations.id }).from(conversations)
      .where(and(eq(conversations.tenantId, tenant.id), eq(conversations.channel, "voice"),
        like(conversations.externalThreadId, "browser\\_%"))),
    db.select({ conversationId: leads.conversationId, source: leads.source, channel: leads.sourceChannel }).from(leads)
      .where(and(eq(leads.tenantId, tenant.id), gte(leads.createdAt, since), lt(leads.createdAt, now))),
    db.select({ type: events.type, conversationId: events.conversationId, payload: events.payload }).from(events)
      .where(and(eq(events.tenantId, tenant.id), inArray(events.type, ["appointment_booked", "escalated_to_human"]),
        gte(events.createdAt, since), lt(events.createdAt, now))),
    db.query.locations.findFirst({ where: eq(locations.tenantId, tenant.id) }),
    db.select({ campaign: outreachAssignments.campaign, last: max(outreachAssignments.assignedAt) }).from(outreachAssignments)
      .where(and(eq(outreachAssignments.tenantId, tenant.id), gte(outreachAssignments.assignedAt, since), lt(outreachAssignments.assignedAt, now)))
      .groupBy(outreachAssignments.campaign),
  ]);

  const tests = new Set(testCalls.map((c) => c.id));
  const real = (id: string | null) => !id || !tests.has(id);

  const answered = new Set(replied.map((r) => r.conversationId));
  const firstContact = new Map<string, Date>();
  for (const m of inbound) {
    if (answered.has(m.conversationId) && !firstContact.has(m.conversationId)) firstContact.set(m.conversationId, m.at);
  }
  const testCallsLeftOut = [...firstContact.keys()].filter((id) => tests.has(id)).length;
  const handled = [...firstContact].filter(([id]) => real(id));

  const captured = leadRows.filter((l) => real(l.conversationId));
  const bySource = new Map<string, number>();
  for (const l of captured) bySource.set(l.source ?? l.channel, (bySource.get(l.source ?? l.channel) ?? 0) + 1);

  const hours = location?.hours ?? [];
  const tz = location?.timezone ?? tenant.timezone;

  // Only book_appointment writes this event, so a visit staff added isn't claimed as the AI's.
  const bookedIds = [...new Set(evs.filter((e) => e.type === "appointment_booked" && real(e.conversationId))
    .map((e) => e.payload.appointmentId).filter((id): id is string => typeof id === "string"))];
  const jobs = bookedIds.length
    ? await db.select({ status: appointments.status, leadId: leads.id, estimate: leads.estimatedValue }).from(appointments)
        .leftJoin(leads, and(eq(leads.id, appointments.leadId), eq(leads.tenantId, tenant.id)))
        .where(and(eq(appointments.tenantId, tenant.id), inArray(appointments.id, bookedIds)))
    : [];
  const standing = jobs.filter((j) => j.status !== "cancelled" && j.status !== "no_show");
  // Two visits for one lead are one job's worth of value.
  const estimates = new Map<string, number>();
  for (const j of standing) if (j.leadId && Number(j.estimate) > 0) estimates.set(j.leadId, Number(j.estimate));
  const withEstimate = standing.filter((j) => j.leadId && estimates.has(j.leadId)).length;

  const lifts = (await Promise.all(campaigns
    .sort((a, b) => Number(b.last) - Number(a.last))
    .map((c) => measureLift(tenant.id, c.campaign))))
    .filter((r): r is LiftReport => r !== null)
    .map(judged);

  return {
    tenant, days, since, until: now, timezone: tz,
    demo: tenant.slug === "demo-hvac",
    conversationsHandled: handled.length,
    testCallsLeftOut,
    leadsCaptured: captured.length,
    leadSources: [...bySource].map(([source, leads]) => ({ source, leads })).sort((a, b) => b.leads - a.leads),
    booked: {
      standing: standing.length,
      cancelled: jobs.filter((j) => j.status === "cancelled").length,
      noShow: jobs.filter((j) => j.status === "no_show").length,
    },
    /** Null when no opening hours are set, so nothing can be called after-hours. */
    outsideHours: hours.length ? handled.filter(([, at]) => !isOpen(at, hours, tz)).length : null,
    estimate: {
      total: withEstimate ? [...estimates.values()].reduce((a, b) => a + b, 0) : null,
      jobsWithEstimate: withEstimate,
      jobs: standing.length,
      currency: tenant.settings?.currency ?? "USD",
    },
    handovers: new Set(evs.filter((e) => e.type === "escalated_to_human" && e.conversationId && real(e.conversationId))
      .map((e) => e.conversationId)).size,
    campaignsRun: campaigns.length,
    campaigns: lifts,
  };
}
