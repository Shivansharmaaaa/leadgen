import { sql, type SQL } from "drizzle-orm";
import { db, tenants } from "@/server/db";
import { emailConfigured } from "@/server/channels/email";
import { twilioConfigured } from "@/server/channels/twilio";
import { RESERVED_SLUGS } from "@/server/features/onboarding";
import { google } from "@/server/integrations/google";
import { outlook } from "@/server/integrations/outlook";
import { stripeConfig } from "@/server/integrations/stripe";

/**
 * Every business at once, for the operator. Counts only: no customer's name,
 * number or words leave here, so the page can be open on a shared screen.
 * One grouped query for each kind of record, never one for each business.
 */
export const WAITING_MINUTES = 60;
const DAY = 86_400_000;

export type Status = "Setting up" | "Live" | "Quiet";
export type Problem = { count: number; /** Follows the business's name: "has nobody to alert". */ what: string; open: "dashboard" | "inbox" | "settings" };
export type BusinessRow = {
  slug: string; name: string; kind: string; country: string;
  /** Ours, made up, or left by a test run: shown apart and never counted. */
  pretend: "Demo" | "Test" | null;
  status: Status;
  calls: [week: number, month: number]; chats: [number, number]; leads: [number, number]; bookings: [number, number];
  lastActivity: Date | null;
  problems: Problem[];
};

/** A page made for one prospect, a made-up business from our seed scripts, or one a test left behind. */
export function pretendKind(t: { slug: string; settings: unknown }): BusinessRow["pretend"] {
  if ((t.settings as { demo?: unknown } | null)?.demo) return "Demo";
  return RESERVED_SLUGS.has(t.slug) || /-test-\d+(?:-\w+)?$/.test(t.slug) ? "Test" : null;
}

type Counted = Record<string, number | string | null> & { tenant_id: string };

export async function adminOverview(now = new Date()) {
  const week = new Date(now.getTime() - 7 * DAY).toISOString(), month = new Date(now.getTime() - 30 * DAY).toISOString();
  const overdueBefore = new Date(now.getTime() - 10 * 60_000).toISOString(), waitingBefore = new Date(now.getTime() - WAITING_MINUTES * 60_000).toISOString();
  const grouped = async (q: SQL) => new Map((await db.execute<Counted>(q)).map((r) => [r.tenant_id, r]));

  const [all, talks, leads, bookings, late, sends, waiting, calendars, payments, routes, people] = await Promise.all([
    db.select().from(tenants),
    // A call made from the voice page is one of us trying it out.
    grouped(sql`select tenant_id,
        count(*) filter (where channel = 'voice' and created_at >= ${week})::int calls7, count(*) filter (where channel = 'voice' and created_at >= ${month})::int calls30,
        count(*) filter (where channel <> 'voice' and created_at >= ${week})::int chats7, count(*) filter (where channel <> 'voice' and created_at >= ${month})::int chats30,
        max(last_message_at)::text last
      from conversations where coalesce(external_thread_id, '') not like 'browser\\_%' group by tenant_id`),
    grouped(sql`select tenant_id, count(*) filter (where created_at >= ${week})::int n7, count(*)::int n30 from leads where created_at >= ${month} group by tenant_id`),
    grouped(sql`select tenant_id, count(*) filter (where created_at >= ${week})::int n7, count(*)::int n30 from appointments
      where created_at >= ${month} and status <> 'cancelled' group by tenant_id`),
    // Work that belongs to no business has no tenant; coalesced so it isn't lost.
    grouped(sql`select coalesce(tenant_id::text, '') tenant_id, count(*) filter (where status = 'pending' and run_at < ${overdueBefore})::int overdue,
        count(*) filter (where status = 'dead' and run_at >= ${week})::int dead
      from jobs where status in ('pending', 'dead') group by tenant_id`),
    grouped(sql`select tenant_id, count(*)::int n from messages where direction = 'outbound' and status = 'failed' and created_at >= ${week} group by tenant_id`),
    // The AI has stopped, or its reply is held, and no person has answered since they last wrote. Someone who said STOP isn't waiting.
    grouped(sql`select c.tenant_id, count(*)::int n from conversations c
      join contacts p on p.id = c.contact_id and not p.do_not_contact
      join lateral (select max(created_at) filter (where direction = 'inbound') wrote,
          max(created_at) filter (where direction = 'outbound' and author_type = 'human') answered,
          max(created_at) filter (where status = 'held_for_review') held
        from messages m where m.conversation_id = c.id) m on true
      where c.status = 'open' and c.last_message_at >= ${month} and coalesce(c.external_thread_id, '') not like 'browser\\_%'
        and (c.ai_paused or m.held >= m.wrote) and m.wrote < ${waitingBefore} and (m.answered is null or m.answered < m.wrote)
      group by c.tenant_id`),
    grouped(sql`select tenant_id, (status <> 'connected')::int reconnect, (failures > 0)::int failing from calendar_connections`),
    grouped(sql`select tenant_id, (status in ('past_due', 'unpaid'))::int late, (live_subscriptions > 1)::int twice from billing where live = ${stripeConfig()?.live ?? true}`),
    grouped(sql`select tenant_id, count(*) filter (where channel in ('voice', 'sms'))::int numbers, count(*)::int any_route from channel_accounts where status = 'active' group by tenant_id`),
    grouped(sql`select tenant_id, count(*) filter (where alerts and phone is not null)::int alerted from staff group by tenant_id`),
  ]);

  // The deployment's own number answers as one business unless it is registered to another (see goLiveStatus).
  const shared = process.env.TWILIO_PHONE_NUMBER;
  const [taken] = shared ? await db.execute(sql`select 1 from channel_accounts where external_account_id = ${shared} limit 1`) : [];
  const sharedSlug = shared && !taken ? process.env.DEFAULT_TENANT ?? "northside-hvac" : null;
  const operatorSlug = process.env.OPERATOR_TENANT_SLUG ?? "_leadgen";

  const rows = all.filter((t) => t.slug !== operatorSlug).map((t): BusinessRow => {
    const n = (m: Map<string, Counted>, k: string) => Number(m.get(t.id)?.[k] ?? 0);
    const last = talks.get(t.id)?.last, lastActivity = last ? new Date(last as string) : null;
    const number = n(routes, "numbers") > 0 || t.slug === sharedSlug;
    const reachable = number || n(routes, "any_route") > 0 || (t.settings?.webchatOrigins ?? []).length > 0;
    const problems: Problem[] = [];
    const add = (count: number, one: string, open: Problem["open"], many = one) => { if (count) problems.push({ count, what: count === 1 ? one : many.replace("#", String(count)), open }); };
    add(n(waiting, "n"), "has 1 person waiting over an hour for a reply", "inbox", "has # people waiting over an hour for a reply");
    add(n(late, "overdue"), "has 1 overdue task: a reminder, alert or follow-up hasn't gone out", "dashboard", "has # overdue tasks: reminders, alerts or follow-ups haven't gone out");
    add(n(late, "dead"), "has 1 task that was given up on this week", "dashboard", "has # tasks that were given up on this week");
    add(n(sends, "n"), "has 1 message that failed to send this week", "inbox", "has # messages that failed to send this week");
    add(n(calendars, "reconnect"), "has to connect its calendar again", "settings");
    add(n(calendars, "failing"), "has a calendar that isn't syncing", "settings");
    add(n(payments, "late"), "has a payment that didn't go through", "dashboard");
    add(n(payments, "twice"), "is paying twice", "dashboard");
    add(number ? 0 : 1, "has no phone number", "settings");
    add(n(people, "alerted") ? 0 : 1, "has nobody to alert", "settings");
    return {
      slug: t.slug, name: t.settings?.businessName ?? t.name, kind: t.vertical.replaceAll("_", " "), country: t.country, pretend: pretendKind(t),
      status: !reachable ? "Setting up" : lastActivity && lastActivity.toISOString() >= week ? "Live" : "Quiet",
      calls: [n(talks, "calls7"), n(talks, "calls30")], chats: [n(talks, "chats7"), n(talks, "chats30")],
      leads: [n(leads, "n7"), n(leads, "n30")], bookings: [n(bookings, "n7"), n(bookings, "n30")],
      lastActivity, problems,
    };
  }).sort((a, b) => b.problems.length - a.problems.length || a.name.localeCompare(b.name));

  const real = rows.filter((r) => !r.pretend), total = (k: "calls" | "chats" | "leads" | "bookings") =>
    real.reduce(([w, m], r): [number, number] => [w + r[k][0], m + r[k][1]], [0, 0]);
  return {
    real, pretend: rows.filter((r) => r.pretend),
    totals: { calls: total("calls"), chats: total("chats"), leads: total("leads"), bookings: total("bookings") },
    overdue: [...late.values()].reduce((s, r) => s + Number(r.overdue), 0),
  };
}

/** Which outside services this server has been given. Yes or no only: never a value, nor part of one. */
export function services(): { name: string; ready: boolean; without: string }[] {
  const has = (...names: string[]) => names.every((n) => Boolean(process.env[n]?.trim()));
  const url = process.env.APP_URL ?? "";
  return [
    { name: "Operator password", ready: has("ADMIN_PASSWORD"), without: "A public server refuses every sign-in." },
    { name: "Public web address", ready: URL.canParse(url) && !/^(?:localhost|127\.|\[::1)/.test(new URL(url).hostname), without: "Links in messages point to this computer." },
    { name: "Calls and texts (Twilio)", ready: twilioConfigured(), without: "No real call or text goes in or out." },
    { name: "Sending email", ready: emailConfigured(), without: "No email goes out, including notes about demo requests." },
    { name: "Receiving email", ready: has("EMAIL_INBOUND_TOKEN"), without: "Replies by email don't arrive." },
    { name: "Claude for answers", ready: has("ANTHROPIC_API_KEY"), without: "Answers come from a model on this computer." },
    { name: "Payments (Stripe)", ready: Boolean(stripeConfig()), without: "Nobody can be charged." },
    { name: "Google Calendar", ready: Boolean(google.config()), without: "Owners can't connect it." },
    { name: "Outlook Calendar", ready: Boolean(outlook.config()), without: "Owners can't connect it." },
  ];
}
