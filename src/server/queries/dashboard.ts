import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  db, tenants, events, leads, appointments, conversations, messages, agentRuns, contacts, locations,
  type BusinessHours,
} from "@/server/db";
import { slaReport } from "@/server/features/sla";
import { coachReport } from "@/server/features/scoring";
import { isOpen } from "@/server/features/staff-alerts";
import { jobsToClose } from "@/server/features/appointment-outcomes";
import { quoteBoard } from "@/server/features/quotes";
import { getResults, judged } from "./results";
import { sourceRoi } from "./source-roi";
import { overdueJobs } from "./health";
import { todaysBookings } from "./today";
import { buildReactivationList } from "@/server/features/reactivation";
import { findCrossSellOpportunities } from "@/server/features/referrals";
import { measureLift, type LiftReport } from "@/server/learning/incrementality";
import { outreachAssignments } from "@/server/db";

/** A reply only counts as one once it reached them. */
const REACHED = ["sent", "delivered", "read"] as const;
/** Older than this, nobody is still waiting for an answer. */
const STILL_WAITING_DAYS = 30;

/**
 * Who in this business's inbox needs a person: handed over and not answered
 * since, or a reply held back until someone reads it. Answering them, or
 * handing them back to the assistant, takes them off. Newest first.
 */
export async function whoNeedsYou(tenantId: string) {
  const since = new Date(Date.now() - STILL_WAITING_DAYS * 86400_000);
  const who = { conversationId: conversations.id, channel: conversations.channel, name: contacts.displayName, phone: contacts.primaryPhone, email: contacts.primaryEmail, doNotContact: contacts.doNotContact };
  const mine = and(eq(conversations.tenantId, tenantId), eq(contacts.tenantId, tenantId));
  const [paused, held] = await Promise.all([
    db.select({ ...who, at: conversations.lastMessageAt }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .where(and(mine, eq(conversations.aiPaused, true), gte(conversations.lastMessageAt, since))).orderBy(desc(conversations.lastMessageAt)).limit(200),
    db.select({ ...who, messageId: messages.id, body: messages.body, at: messages.createdAt, reason: sql<string | null>`${messages.meta}->>'holdReason'` })
      .from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).innerJoin(contacts, eq(contacts.id, conversations.contactId))
      // What was already said on a call can't be held back any more.
      .where(and(mine, eq(messages.status, "held_for_review"), sql`coalesce(${messages.meta}->>'alreadySpoken', '') <> 'true'`)).orderBy(desc(messages.createdAt)).limit(50),
  ]);
  const ids = paused.map((c) => c.conversationId);
  const [turns, handed] = ids.length ? await Promise.all([
    db.select({
      id: messages.conversationId,
      theirs: sql<string | null>`max(${messages.createdAt}) filter (where ${messages.direction} = 'inbound')`,
      ours: sql<string | null>`max(${messages.createdAt}) filter (where ${messages.direction} = 'outbound' and ${inArray(messages.status, [...REACHED])})`,
      person: sql<string | null>`max(${messages.createdAt}) filter (where ${messages.authorType} = 'human' and ${inArray(messages.status, [...REACHED])})`,
    }).from(messages).where(inArray(messages.conversationId, ids)).groupBy(messages.conversationId),
    db.selectDistinctOn([events.conversationId], { id: events.conversationId, at: events.createdAt, reason: sql<string | null>`${events.payload}->>'reason'` })
      .from(events).where(and(eq(events.tenantId, tenantId), eq(events.type, "escalated_to_human"), inArray(events.conversationId, ids)))
      .orderBy(events.conversationId, desc(events.createdAt)),
  ]) : [[], []];
  const time = (v: string | null | undefined) => (v ? new Date(v).getTime() : 0);
  const people = paused.flatMap((c) => {
    const t = turns.find((x) => x.id === c.conversationId), h = handed.find((x) => x.id === c.conversationId);
    const wrote = time(t?.theirs) > time(t?.ours);
    // Someone who said STOP is owed an answer only if they write again.
    const unanswered = wrote || (!c.doNotContact && h && h.at.getTime() > time(t?.person));
    return unanswered ? [{ ...c, reason: h?.reason ?? null, handedOver: Boolean(h) }] : [];
  });
  return { people, held };
}

/**
 * Everything the owner-facing dashboard shows.
 *
 * This is the retention product. Clients do not churn because the AI was bad;
 * they churn because they cannot see what it did. Every number here answers
 * "what did I get for my money this month".
 */
export async function getDashboard(tenantSlug: string, days = 30) {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.slug, tenantSlug) });
  if (!tenant) return null;

  const since = new Date(Date.now() - days * 86400_000);

  const [evs, leadRows, apptRows, convRows, runs, sla, reactivation, crossSell, coach, location, toClose, overdue] =
    await Promise.all([
      db.query.events.findMany({
        where: and(eq(events.tenantId, tenant.id), gte(events.createdAt, since)),
      }),
      db.query.leads.findMany({
        where: and(eq(leads.tenantId, tenant.id), gte(leads.createdAt, since)),
        orderBy: desc(leads.createdAt),
      }),
      db.query.appointments.findMany({
        where: and(eq(appointments.tenantId, tenant.id), gte(appointments.createdAt, since)),
        orderBy: desc(appointments.startsAt),
      }),
      db.query.conversations.findMany({
        where: and(eq(conversations.tenantId, tenant.id), gte(conversations.createdAt, since)),
      }),
      db.query.agentRuns.findMany({
        where: and(eq(agentRuns.tenantId, tenant.id), gte(agentRuns.createdAt, since)),
      }),
      slaReport(tenant.id, days),
      buildReactivationList(tenant.id, { minDaysDormant: 7, limit: 8 }),
      findCrossSellOpportunities(tenant.id, 8),
      coachReport(tenant.id, days),
      db.query.locations.findFirst({ where: eq(locations.tenantId, tenant.id) }),
      jobsToClose(tenant.id),
      overdueJobs(tenant.id),
    ]);

  const count = (type: string) => evs.filter((e) => e.type === type).length;

  // Incrementality: one lift report per campaign that has a holdout.
  const campaigns = await db
    .selectDistinct({ campaign: outreachAssignments.campaign })
    .from(outreachAssignments)
    .where(eq(outreachAssignments.tenantId, tenant.id));

  const liftReports = (
    await Promise.all(campaigns.map((c) => measureLift(tenant.id, c.campaign)))
  ).filter((r): r is LiftReport => r !== null).map(judged);

  const byChannel = new Map<string, number>();
  for (const c of convRows) byChannel.set(c.channel, (byChannel.get(c.channel) ?? 0) + 1);

  // Against the business's own hours and time zone (this was a UTC proxy
  // for 8-5 Eastern, wrong for every other tenant).
  const tz = location?.timezone ?? tenant.timezone;
  const hours = (location?.hours ?? []) as BusinessHours[];
  const [today, quotes, needsYou, results, calls] = await Promise.all([
    todaysBookings(tenant.id, tz), quoteBoard(tenant, tz), whoNeedsYou(tenant.id), getResults(tenantSlug, days),
    // Calls the assistant answered, without the owner's own tries from the voice page.
    db.select({ n: sql<number>`count(distinct ${conversations.id})::int` }).from(conversations).innerJoin(messages, eq(messages.conversationId, conversations.id))
      .where(and(eq(conversations.tenantId, tenant.id), eq(conversations.channel, "voice"), gte(messages.createdAt, since),
        eq(messages.direction, "outbound"), eq(messages.authorType, "ai"), inArray(messages.status, [...REACHED]),
        sql`coalesce(${conversations.externalThreadId}, '') not like 'browser\\_%'`)),
  ]);
  const afterHoursConversations = hours.length
    ? convRows.filter((c) => !isOpen(c.createdAt, hours, tz)).length
    : 0;

  // Which lead sources turn into bookings. A source is the form or marketplace
  // when intake recorded one, otherwise the channel the person used.
  const sourceRows = new Map<string, { source: string; leads: number; booked: number }>();
  for (const l of leadRows) {
    const key = l.source ?? l.sourceChannel;
    const row = sourceRows.get(key) ?? { source: key, leads: 0, booked: 0 };
    row.leads++;
    if (l.status === "booked" || l.status === "won") row.booked++;
    sourceRows.set(key, row);
  }

  // What the client's website forms are getting wrong, in their words.
  const formProblems = new Map<string, number>();
  let leadsNotTexted = 0;
  for (const e of evs.filter((e) => e.type === "lead_intake")) {
    const consent = e.payload.consent as { sms?: boolean; problems?: string[] } | undefined;
    // Only leads that could have been texted: an email-only lead was answered by email.
    if (e.payload.channel === "email") continue;
    if (consent && consent.sms === false) {
      leadsNotTexted++;
      for (const p of consent.problems ?? []) formProblems.set(p, (formProblems.get(p) ?? 0) + 1);
    }
  }

  const alertEvents = evs.filter((e) => e.type === "staff_alert");
  const alertRecipients = alertEvents.flatMap((e) => (e.payload.recipients as { ok?: boolean; error?: string }[] | undefined) ?? []);
  const alertErrors = [...new Set(alertRecipients.filter((r) => !r.ok && r.error).map((r) => r.error!))];
  const alertProblems = [...new Set(alertEvents.map((e) => e.payload.problem).filter((p): p is string => typeof p === "string"))];

  const booked = apptRows.filter((a) => a.status === "confirmed" || a.status === "completed");
  const pipelineValue = leadRows.reduce((s, l) => s + Number(l.estimatedValue ?? 0), 0);
  const aiCost = runs.reduce((s, r) => s + Number(r.costUsd), 0);

  return {
    tenant,
    timezone: tz,
    days,
    headline: {
      conversationsHandled: convRows.length,
      leadsCaptured: leadRows.length,
      appointmentsBooked: booked.length,
      afterHoursConversations,
      escalations: count("escalated_to_human"),
      repliesHeld: count("reply_held"),
      missedCallTextBacks: count("missed_call_text_back"),
      pipelineValue,
      aiCost,
    },
    sla,
    coach,
    leadSources: sourceRoi([...sourceRows.values()].sort((a, b) => b.leads - a.leads), tenant.settings?.sourceSpend, days),
    forms: {
      leadsNotTexted,
      problems: [...formProblems.entries()].sort((a, b) => b[1] - a[1]),
    },
    appointmentsOps: {
      remindersSent: evs.filter((e) => e.type === "appointment_reminder" && e.payload.sent === true).length,
      confirmedByCustomer: apptRows.filter((a) => a.customerConfirmedAt).length,
      rescheduleRequests: apptRows.filter((a) => a.rescheduleRequestedAt && a.status === "pending").length,
      noShows: apptRows.filter((a) => a.status === "no_show").length,
    },
    alerts: {
      sent: alertRecipients.filter((r) => r.ok).length,
      failed: alertRecipients.filter((r) => !r.ok).length,
      heldForOpening: alertEvents.filter((e) => e.payload.deferredUntil).length,
      problems: [...alertErrors, ...alertProblems],
    },
    optOuts: count("opt_out"),
    jobsToClose: toClose,
    overdue,
    byChannel: [...byChannel.entries()].sort((a, b) => b[1] - a[1]),
    recentLeads: leadRows.slice(0, 10),
    today,
    quotes,
    needsYou,
    /** The same figures as /results, so the two pages never disagree. */
    results: results!,
    callsAnswered: calls[0].n,
    reactivation,
    crossSell,
    liftReports,
    agentRuns: runs.length,
    avgLatencyMs: runs.length
      ? Math.round(runs.reduce((s, r) => s + r.latencyMs, 0) / runs.length)
      : 0,
  };
}

export type InboxView = "all" | "waiting" | "attention";

/** The latest conversations as a list, and one of them in full. */
export async function getInbox(tenantSlug: string, focus?: string, view: InboxView = "all") {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.slug, tenantSlug) });
  if (!tenant) return null;

  // "Worth a look": the threads the scorer says a lead may have slipped
  // in, worst first, each with what was missed.
  const [coach, { people, held }] = await Promise.all([coachReport(tenant.id, 30), whoNeedsYou(tenant.id)]);
  const missed = new Map(coach.needsAttention.map((n) => [n.conversationId, n.flags.filter((f) => f.severity === "high").map((f) => f.detail)]));
  const waiting = new Map(people.map((p) => [p.conversationId, p])), holding = new Set(held.map((h) => h.conversationId));
  const needs = [...new Set([...waiting.keys(), ...holding])];

  const rows = (ids?: string[]) => db.select({ conversation: conversations, contact: contacts }).from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(and(eq(conversations.tenantId, tenant.id), ids && inArray(conversations.id, ids)))
    .orderBy(desc(conversations.lastMessageAt)).limit(40);
  const only = view === "attention" ? [...missed.keys()] : view === "waiting" ? needs : undefined;
  const list = only?.length === 0 ? [] : await rows(only);
  if (view === "attention") list.sort((a, b) => only!.indexOf(a.conversation.id) - only!.indexOf(b.conversation.id));

  // One linked from a staff alert or the dashboard opens even if it has dropped out of the latest 40.
  const asked = focus && /^[0-9a-f-]{36}$/i.test(focus) ? list.find((r) => r.conversation.id === focus) ?? (await rows([focus]))[0] : undefined;
  const shown = asked ?? list[0];
  const [last, thread] = await Promise.all([
    list.length ? db.selectDistinctOn([messages.conversationId], { id: messages.conversationId, body: messages.body, direction: messages.direction, status: messages.status }).from(messages)
      .where(inArray(messages.conversationId, list.map((r) => r.conversation.id))).orderBy(messages.conversationId, desc(messages.createdAt)) : [],
    shown ? db.query.messages.findMany({ where: eq(messages.conversationId, shown.conversation.id), orderBy: desc(messages.createdAt), limit: 50 }) : [],
  ]);
  const about = (id: string) => ({ waiting: waiting.get(id) ?? null, holding: holding.has(id), missed: missed.get(id) ?? [] });
  return {
    tenant, view,
    list: list.map((r) => ({ ...r, ...about(r.conversation.id), last: last.find((m) => m.id === r.conversation.id) ?? null })),
    open: shown ? { ...shown, ...about(shown.conversation.id), messages: thread.reverse() } : null,
    /** False when nothing was asked for and the first is only shown beside the list. */
    chosen: Boolean(asked),
    waitingCount: needs.length, attentionCount: coach.needsAttention.length,
  };
}

/** Every channel one person is reachable on — the cross-channel timeline. */
export async function getContactTimeline(contactId: string) {
  const [contact, identities, msgs] = await Promise.all([
    db.query.contacts.findFirst({ where: eq(contacts.id, contactId) }),
    db.query.contactIdentities.findMany({
      where: eq(sql`contact_id`, contactId) as never,
    }).catch(() => []),
    db.select({
      body: messages.body,
      channel: messages.channel,
      direction: messages.direction,
      createdAt: messages.createdAt,
    })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(eq(conversations.contactId, contactId))
      .orderBy(desc(messages.createdAt))
      .limit(100),
  ]);
  return { contact, identities, messages: msgs.reverse() };
}
