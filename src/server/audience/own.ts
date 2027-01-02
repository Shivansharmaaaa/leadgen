import { and, eq, gte, like } from "drizzle-orm";
import { appointments, conversations, db, leads, locations, tenants } from "@/server/db";
import { isOpen } from "@/server/features/staff-alerts";
import { cautionsFor, sensitiveTrait, workKind, type Brief, type Evidence } from "./plan";
import { PLANNED, URGENT, type ChannelId } from "./playbook";

/**
 * Who already buys, from this business's own enquiries and completed jobs.
 *
 * Counts only, for one tenant, and never a group of fewer than MIN_GROUP
 * different customers: a group of two is two people, not a pattern. Nothing
 * here names, scores or exports anyone, and no other business's data is read.
 */
export const MIN_GROUP = 5;
/** A share of enquiries needs more behind it than a count does. */
const MIN_ENQUIRIES = 20;
const DAYS = 365;
/** Enquiries newer than this may still become jobs, so they don't count against the close rate. */
const SETTLED_DAYS = 30;
const DAY = 86400_000;

/** How a lead's recorded source maps to somewhere the plan can spend. */
const SOURCES: Record<string, { name: string; channel?: ChannelId }> = {
  website: { name: "Your website" }, google_lsa: { name: "Google local lead ads", channel: "google_local" },
  angi: { name: "Angi" }, thumbtack: { name: "Thumbtack" }, facebook_lead_ad: { name: "Facebook lead ads", channel: "meta_broad" },
  zapier: { name: "Zapier" }, ai_assistant: { name: "AI assistants" }, other: { name: "Other forms" }, voice: { name: "Phone calls" }, sms: { name: "Texts" },
  webchat: { name: "Website chat" }, email: { name: "Email" }, instagram: { name: "Instagram messages" },
  messenger: { name: "Facebook messages" }, whatsapp: { name: "WhatsApp" }, gbp_review: { name: "Google reviews" },
};
export const SITUATIONS = { urgent: "Needed it fixed fast", planned: "Planned a bigger job" } as const;
type Situation = keyof typeof SITUATIONS;

export type OwnJobs = {
  enquiries: number;
  completed: number;
  /** Completed jobs by kind, source and service; only groups of MIN_GROUP customers or more. */
  situations: { id: Situation; jobs: number; value: number | null }[];
  sources: { id: string; name: string; enquiries: number; jobs: number; costPerJob: number | null; jobWorth: number | null }[];
  services: { name: string; jobs: number; value: number | null }[];
  /** Customers with more than one completed job. */
  repeat: number | null;
  /** Share of the enquiries behind completed jobs that arrived outside opening hours. */
  outsideHours: number | null;
  typicalValue: number | null;
  closeRate: number | null;
  /** The most an enquiry can cost before a job from it loses money. */
  enquiryWorth: number | null;
  /** The services were left out because they could reveal something private about customers. */
  servicesHidden: boolean;
  evidence: Evidence;
};

/** What kind of buying moment a job was. Null when the record doesn't say: "this month" is also what gets filled in when nobody asked. */
export function situationOf(service: string | null, urgency: string | null): Situation | null {
  const text = service ?? "";
  if (PLANNED.test(text)) return "planned";
  if (urgency === "emergency" || URGENT.test(text)) return "urgent";
  return urgency === "researching" ? "planned" : null;
}

type Job = { contactId: string; service: string | null; source: string | null; situation: Situation | null; value: number | null; asked: Date | null };
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const people = (jobs: { contactId: string }[]) => new Set(jobs.map((j) => j.contactId)).size;
/** The middle value: one huge job must not speak for the rest. Most of the group needs a figure. */
const typical = (jobs: Job[]) => {
  const v = jobs.flatMap((j) => (j.value ? [j] : []));
  return people(v) >= MIN_GROUP && v.length * 2 >= jobs.length ? median(v.map((j) => j.value!)) : null;
};
function groups<K extends string>(jobs: Job[], by: (j: Job) => K | null): [K, Job[]][] {
  const out = new Map<K, Job[]>();
  for (const j of jobs) { const k = by(j); if (k) out.set(k, [...(out.get(k) ?? []), j]); }
  return [...out].filter(([, list]) => people(list) >= MIN_GROUP).sort((a, b) => b[1].length - a[1].length);
}

/** Null when there are too few completed jobs to say anything. */
export async function getOwnJobs(tenantId: string, brief: Brief, now = new Date()): Promise<OwnJobs | null> {
  const since = new Date(now.getTime() - DAYS * DAY);
  const [tenant, location, leadRows, done, tests] = await Promise.all([
    db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) }),
    db.query.locations.findFirst({ where: eq(locations.tenantId, tenantId) }),
    db.select({
      id: leads.id, contactId: leads.contactId, conversationId: leads.conversationId, status: leads.status, service: leads.service,
      urgency: leads.urgency, value: leads.estimatedValue, source: leads.source, channel: leads.sourceChannel, at: leads.createdAt,
    }).from(leads).where(and(eq(leads.tenantId, tenantId), gte(leads.createdAt, since))),
    db.select({ leadId: appointments.leadId, contactId: appointments.contactId, service: appointments.service }).from(appointments)
      .where(and(eq(appointments.tenantId, tenantId), eq(appointments.status, "completed"), gte(appointments.startsAt, since))),
    // Calls made from the voice page are the owner trying it out.
    db.select({ id: conversations.id }).from(conversations)
      .where(and(eq(conversations.tenantId, tenantId), eq(conversations.channel, "voice"), like(conversations.externalThreadId, "browser\\_%"))),
  ]);
  const testCalls = new Set(tests.map((t) => t.id));
  const enquiries = leadRows.filter((l) => !l.conversationId || !testCalls.has(l.conversationId));

  // One job per lead however many visits it took; a visit with no lead is a job of its own.
  const visited = new Map(done.filter((a) => a.leadId).map((a) => [a.leadId!, a.service]));
  const won = enquiries.filter((l) => l.status === "won" || visited.has(l.id));
  const known = new Set(leadRows.map((l) => l.id));
  const jobs: Job[] = [
    ...won.map((l) => {
      const service = visited.get(l.id) ?? l.service;
      return { contactId: l.contactId, service, source: l.source ?? l.channel, situation: situationOf(service, l.urgency), value: Number(l.value) > 0 ? Number(l.value) : null, asked: l.at };
    }),
    ...done.filter((a) => !a.leadId || !known.has(a.leadId))
      .map((a) => ({ contactId: a.contactId, service: a.service, source: null, situation: situationOf(a.service, null), value: null, asked: null })),
  ];
  if (people(jobs) < MIN_GROUP) return null;

  // A plan for replacements should be judged on past replacements, not on call-outs.
  const kind = brief.kind === "local_service" ? workKind(brief.sells) : null;
  const relevant = <T extends { situation: Situation | null }>(list: T[]) => (kind ? list.filter((j) => j.situation === kind) : list);
  const share = (brief.marginPct * brief.orders) / 100, value = typical(relevant(jobs));
  const spend = tenant?.settings?.sourceSpend ?? {};
  const oldest = enquiries.reduce((m, l) => Math.min(m, l.at.getTime()), now.getTime());
  const months = Math.max(1, (now.getTime() - oldest) / DAY / 30);
  const sources = groups(jobs, (j) => j.source).map(([id, list]) => ({
    id, name: SOURCES[id]?.name ?? "Other", jobs: list.length,
    enquiries: enquiries.filter((l) => (l.source ?? l.channel) === id).length,
    // Judged on the jobs it brought: a source of replacements can cost more per job than a source of call-outs.
    jobWorth: (typical(list) ?? (kind ? 0 : brief.price)) * share || null,
    costPerJob: spend[id] ? (spend[id] * months) / list.length : null,
  }));

  const situations = groups(jobs, (j) => j.situation).map(([id, list]) => ({ id, jobs: list.length, value: typical(list) }));
  // Worth of a group: jobs times typical value where every group has one, or else just jobs.
  const valued = situations.every((s) => s.value);
  const weight = (s: (typeof situations)[number]) => s.jobs * (valued ? s.value! : 1);
  const ranked = [...situations].sort((a, b) => weight(b) - weight(a));

  // A service list for a clinic says what its patients have.
  const servicesHidden = cautionsFor(brief.sells).some((c) => c.noLists);
  const tidy = (s: string | null) => s?.toLowerCase().replace(/\s+/g, " ").trim() || null;
  const services = servicesHidden ? [] : groups(jobs, (j) => tidy(j.service)).filter(([name]) => !sensitiveTrait(name)).slice(0, 5)
    .map(([name, list]) => ({ name: list[0].service!.trim(), jobs: list.length, value: typical(list) }));

  const count = new Map<string, number>();
  for (const j of jobs) count.set(j.contactId, (count.get(j.contactId) ?? 0) + 1);
  const repeat = [...count.values()].filter((n) => n > 1).length;

  const hours = location?.hours ?? [];
  const timed = jobs.filter((j) => j.asked);
  const outside = hours.length ? timed.filter((j) => !isOpen(j.asked!, hours, location?.timezone ?? tenant?.timezone ?? "UTC")) : [];

  const settled = relevant(enquiries.map((l) => ({ ...l, situation: situationOf(visited.get(l.id) ?? l.service, l.urgency) }))).filter((l) => now.getTime() - l.at.getTime() >= SETTLED_DAYS * DAY);
  const settledWon = settled.filter((l) => l.status === "won" || visited.has(l.id));
  const closeRate = settled.length >= MIN_ENQUIRIES && people(settledWon) >= MIN_GROUP ? settledWon.length / settled.length : null;

  const channels = sources.flatMap((s) => { const channel = SOURCES[s.id]?.channel; return channel ? [{ channel, pays: s.costPerJob && s.jobWorth ? s.costPerJob < s.jobWorth : null }] : []; });
  return {
    enquiries: enquiries.length, completed: jobs.length, situations, sources, services, servicesHidden,
    repeat: repeat >= MIN_GROUP ? repeat : null,
    outsideHours: people(outside) >= MIN_GROUP ? outside.length / timed.length : null,
    typicalValue: value, closeRate,
    // The brief's price or the usual job, whichever is lower: overpaying for enquiries is the costlier mistake.
    enquiryWorth: closeRate && Math.min(brief.price, value ?? brief.price) * share * closeRate,
    evidence: {
      // One group alone is no comparison, but it is still where the jobs come from.
      segments: brief.kind === "local_service" ? ranked.map((s) => s.id) : [],
      // Only when the cost is known: jobs that look free may be the dearest.
      works: channels.filter((c) => c.pays === true).map((c) => c.channel),
      costly: channels.filter((c) => c.pays === false).map((c) => c.channel),
      closeRate,
    },
  };
}
