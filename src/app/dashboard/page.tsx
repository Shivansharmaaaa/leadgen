import { randomUUID } from "node:crypto";
import Link from "next/link";
import { getDashboard } from "@/server/queries/dashboard";
import { SOURCE_LABEL } from "@/server/queries/source-roi";
import { forInNotes, whoIsComing } from "@/server/features/booked-for";
import { paymentProblem } from "@/server/features/billing";
import { formatAmount } from "@/server/features/quotes";
import { pageBusiness } from "@/server/auth/viewer";
import { calendarFlags, calendarStatus } from "@/server/integrations/calendar-sync";
import { Fold, Ledger, Section } from "../_app/parts";
import { NoBusiness, Shell } from "../_app/Shell";
import s from "../_app/app.module.css";
import { whyHandedOver, whyHeld } from "../inbox/words";
import { Board } from "./Board";
import { CalendarChanges } from "./CalendarChanges";
import { CampaignButton } from "./CampaignButton";
import { QuoteForm } from "./QuoteForm";
import { RowButton, rowButtons, RowLink, Table } from "./Table";
import { closeJob, markLead, markQuote, switchQuoteFollowUps } from "./actions";

export const dynamic = "force-dynamic";

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ quote?: string }> }) {
  const b = await pageBusiness("/dashboard");
  const data = b && await getDashboard(b.tenant.slug, 30);
  if (!data) return <NoBusiness />;

  const owner = b.role === "owner", operator = b.viewer.kind === "operator";
  const h = data.headline, r = data.results;
  const money = (n: number, currency = data.tenant.settings?.currency ?? "USD") =>
    new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);

  // The business's clock, not the server's: a 9am booking is 9am where the business is.
  const local = (d: Date, options: Intl.DateTimeFormatOptions) => d.toLocaleString("en-US", { ...options, timeZone: data.timezone });

  // A date with no time in it, so no time zone may move it.
  const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const { quote: editId } = await searchParams;
  const editing = data.quotes.open.find((q) => q.id === editId);

  const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
  const day1 = r.conversationsHandled === 0 && data.recentLeads.length === 0;
  // Someone who may be in danger comes before everyone else.
  const urgent = (c: { reason: string | null }) => /^safety: /.test(c.reason ?? "");
  const held = data.needsYou.held, people = [...data.needsYou.people].sort((a, b) => Number(urgent(b)) - Number(urgent(a)));
  const who = (c: { name: string | null; phone: string | null; email: string | null }) => c.name ?? c.phone ?? c.email ?? "Someone new";
  const toMove = data.appointmentsOps.rescheduleRequests;
  const needs = people.length + held.length + toMove;
  const lateBy = (seconds: number | null) => seconds == null ? "No replies yet" : seconds < 60 ? "Under a minute"
    : seconds < 3600 ? `${Math.round(seconds / 60)} min` : `${Math.round(seconds / 3600)} h`;

  return (
    <Shell b={b} at="/dashboard" title={data.tenant.settings?.businessName ?? data.tenant.name}
      sub={local(new Date(), { weekday: "long", month: "long", day: "numeric" })}>
      <CalendarChanges flags={await calendarFlags(data.tenant.id)} status={await calendarStatus(data.tenant.id)} tz={data.tenant.timezone} />
      {owner && await paymentProblem(data.tenant.id) && (
        <p role="alert" className={`${s.notice} ${s.bad}`}>
          Your last payment didn&apos;t go through. The assistant is still answering. <Link href="/billing">Update your card</Link>
        </p>
      )}
      {data.overdue.count > 0 && (
        <p role="alert" className={`${s.notice} ${s.bad}`}>
          <strong>Reminders and alerts are running late.</strong> The assistant is still answering.{" "}
          {operator ? <>{count(data.overdue.count, "task")} overdue, the oldest by {data.overdue.oldestMinutes} min. Is <code>npm run worker</code> running?</>
            : "Look through the inbox yourself for now, and tell your contact at Leadgen."}
        </p>
      )}

      {needs > 0 && (
        <section className={s.section}>
          <h2>Waiting for you</h2>
          <ul className={s.todo}>
            {people.slice(0, 8).map((c) => (
              <li key={c.conversationId}>
                <span className={s.kind}>{urgent(c) ? "Urgent" : "Needs a person"}</span>
                <div className={s.what}><strong>{who(c)}</strong><span>{c.handedOver ? whyHandedOver(c.reason ?? undefined) : "Wrote after you took over."} {local(c.at, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span></div>
                <div className={s.act}>
                  {c.phone && !c.doNotContact && <a className={s.quiet} href={`tel:${c.phone}`} aria-label={`Call ${who(c)}`}>Call</a>}
                  <Link className={s.button} href={`/inbox?c=${c.conversationId}`} aria-label={`Open the conversation with ${who(c)}`}>Open</Link>
                </div>
              </li>
            ))}
            {held.slice(0, 5).map((c) => (
              <li key={c.messageId}>
                <span className={s.kind}>Reply to check</span>
                <div className={s.what}><strong>{who(c)}</strong><span>The assistant wrote an answer but hasn&apos;t sent it. {whyHeld(c.reason ?? undefined)}</span></div>
                <div className={s.act}><Link className={s.button} href={`/inbox?c=${c.conversationId}`} aria-label={`Check the reply to ${who(c)}`}>Check it</Link></div>
              </li>
            ))}
            {toMove > 0 && (
              <li><span className={s.kind}>New time wanted</span>
                <div className={s.what}><strong>{count(toMove, "customer")} asked to move a booking</strong><span>They replied R to a reminder. Agree a new time with them.</span></div>
                <div className={s.act}><Link className={s.button} href="/inbox">Open the inbox</Link></div></li>
            )}
          </ul>
          {(people.length > 8 || held.length > 5) && <p><Link className={s.quiet} href="/inbox?view=waiting">See everyone who is waiting</Link></p>}
        </section>
      )}

      <Board title={`Today, ${local(new Date(), { weekday: "long" })}`}
        empty={day1 ? "Nothing booked yet. Your assistant is set up and waiting for its first customer: bookings for the day show here, and anyone who needs a person shows above." : "Nothing booked for today."}
        rows={data.today.map((a) => ({
          id: a.id, time: local(a.startsAt, { hour: "numeric", minute: "2-digit" }), what: a.service,
          who: whoIsComing(a.notes, a.name ?? a.phone ?? "(unknown)"),
          ...(a.status === "completed" ? { status: "Done", tone: "done" as const } : a.status === "no_show" ? { status: "Didn't come" }
            : a.status === "pending" ? (a.rescheduleRequestedAt ? { status: "Wants a new time", tone: "ask" as const } : { status: "Not confirmed yet" })
            : { status: a.customerConfirmedAt ? "Confirmed" : "Booked" }),
        }))} />

      {data.jobsToClose.length > 0 && (
        <Section id="past" title="How did these bookings go?" hint="Marking one done counts it as won and asks the customer for a review three hours later.">
          <Table
            head={["When", "Booking", ""]}
            rows={data.jobsToClose.map((a) => ({ ...a, service: [a.service, forInNotes(a.notes)].filter(Boolean).join(", ") })).map((a) => [
              local(a.startsAt, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
              a.service,
              <form key="f" action={closeJob} className={rowButtons}>
                <input type="hidden" name="appointmentId" value={a.id} />
                <RowButton name="outcome" value="completed" label={a.service}>Done</RowButton>
                <RowButton name="outcome" value="no_show" label={a.service}>No-show</RowButton>
                <RowButton name="outcome" value="cancelled" label={a.service}>Cancelled</RowButton>
              </form>,
            ])}
          />
        </Section>
      )}

      <Section id="quotes" title="Quotes" hint={data.quotes.open.length
        ? "Waiting for an answer, longest first. Marking one accepted adds its amount to your estimates. You still mark the lead won yourself."
        : "None waiting for an answer."}>
        {data.quotes.open.length > 0 && (
          <Table
            head={["Customer", "For", "Amount", "Sent", "Valid until", ""]}
            rows={data.quotes.open.map((q) => [
              q.customer,
              <span key="s">{q.service}{q.note && <span style={{ display: "block", fontSize: 14, color: "var(--muted)" }}>{q.note}</span>}</span>,
              <strong key="a">{formatAmount(q.amount, q.currency)}</strong>,
              q.ageDays === 0 ? "Today" : `${count(q.ageDays, "day")} ago`,
              q.validUntil == null ? "No end date" : q.expired
                ? <span key="v" style={{ color: "var(--warn)" }}>{day(q.validUntil)} (expired)</span> : day(q.validUntil),
              <form key="f" action={markQuote} className={rowButtons}>
                <input type="hidden" name="quoteId" value={q.id} />
                <RowButton name="outcome" value="accepted" label={`${q.customer}, ${q.service}`}>Accepted</RowButton>
                <RowButton name="outcome" value="declined" label={`${q.customer}, ${q.service}`}>Declined</RowButton>
                <RowLink href={`/dashboard?quote=${q.id}#quotes`} label={`${q.customer}, ${q.service}`}>Edit</RowLink>
              </form>,
            ])}
          />
        )}
        {editing
          ? <QuoteForm key={editing.id} id={editing.id} currency={editing.currency} now={data.quotes.nowLocal} customers={[]}
              editing={{ customer: editing.customer, service: editing.service, amount: editing.amount, sentAt: editing.sentLocal, validUntil: editing.validUntil ?? "", note: editing.note ?? "" }} />
          : <QuoteForm key="new" id={randomUUID()} currency={data.quotes.currency} now={data.quotes.nowLocal} customers={data.quotes.customers} />}
        {owner && (
          <Fold title={`Automatic follow-ups are ${data.quotes.followUps ? "on" : "off"}`}
            hint="When on, each open quote gets two short messages, 3 and 10 days after you sent it, between 10am and 7pm, if the customer agreed to hear from you. They stop if the customer gets in touch, books or opts out, if the quote is decided or expires, or if you take over the conversation.">
            <form action={switchQuoteFollowUps}>
              <input type="hidden" name="on" value={data.quotes.followUps ? "no" : "yes"} />
              <button className={data.quotes.followUps ? s.quiet : s.button}>{data.quotes.followUps ? "Turn follow-ups off" : "Turn follow-ups on"}</button>
            </form>
          </Fold>
        )}
      </Section>

      <Section title={`The last ${data.days} days`}>
        {day1 ? <p className={s.hint}>Nothing to count yet. Once customers start calling or writing, you&apos;ll see how many were answered, how many booked, and roughly what they are worth.</p> : (
          <Ledger of={[
            { label: "Customers answered", value: r.conversationsHandled, means: `${data.callsAnswered ? `${count(data.callsAnswered, "phone call")} among them. ` : ""}${r.outsideHours ? `${r.outsideHours} got in touch while you were closed.` : "By phone, text, email or chat."}` },
            { label: "New leads", value: r.leadsCaptured, means: "People who wanted something, with their details saved." },
            { label: "Bookings", value: r.booked.standing, means: "Made by the assistant and still standing." },
            { label: "Estimated value", value: r.estimate.total === null ? "Not known" : money(r.estimate.total, r.estimate.currency),
              means: r.estimate.total === null ? "None of those bookings has a price noted yet." : `An estimate for ${r.estimate.jobsWithEstimate} of ${count(r.estimate.jobs, "booking")}. Not what you were paid.` },
          ]} />
        )}
        {!day1 && <p><Link className={s.quiet} href="/results">See or print the full results</Link></p>}
      </Section>

      <Section title="Everything else" rest>
        {data.recentLeads.length > 0 && (
          <Fold title="Recent leads" note={`${data.recentLeads.length} latest`} hint="Mark each one won or lost, so you can see which kinds of lead are worth it.">
            <Table
              head={["Wanted", "When", "Where it stands", "Came from", ""]}
              rows={data.recentLeads.map((l) => [
                l.service ?? "Not clear yet", URGENCY[l.urgency ?? ""] ?? "Didn't say", LEAD[l.status] ?? l.status,
                SOURCE_LABEL[l.source ?? l.sourceChannel] ?? l.source ?? l.sourceChannel,
                l.status === "won" || l.status === "lost" ? "" : (
                  <form key="o" action={markLead} className={rowButtons}>
                    <input type="hidden" name="leadId" value={l.id} />
                    <RowButton name="outcome" value="won" label={l.service ?? "lead"}>Won</RowButton>
                    <RowButton name="outcome" value="lost" label={l.service ?? "lead"}>Lost</RowButton>
                  </form>
                ),
              ])}
            />
          </Fold>
        )}

        {data.coach.needsAttention.length > 0 && (
          <Fold title="Conversations worth a look" note={count(data.coach.needsAttention.length, "conversation")} hint="A customer may have slipped away here. Each line says what was missed.">
            <Table
              head={["Customer", "What was missed", ""]}
              rows={data.coach.needsAttention.map((c) => [
                c.contactName ?? "Someone new",
                c.flags.filter((f) => f.severity === "high").map((f) => f.detail).join(" "),
                <div key="o" className={rowButtons}><RowLink href={`/inbox?c=${c.conversationId}`} label={c.contactName ?? "conversation"}>Open</RowLink></div>,
              ])}
            />
          </Fold>
        )}

        {data.reactivation.length > 0 && (
          <Fold title="Worth getting back to" note={count(data.reactivation.length, "person", "people")} hint="They asked about something and never booked. The ones a message is most likely to help come first.">
            {owner && <CampaignButton timeZone={data.timezone} contactable={data.reactivation.filter((x) => x.contactableVia.some((v) => v === "sms" || v === "email") && x.segment !== "do_not_disturb").length} />}
            <Table
              head={["Name", "Asked about", "Last heard from", "You can", ...(operator ? ["Model"] : [])]}
              rows={data.reactivation.map((x) => [
                x.name ?? "Someone new",
                x.service ?? "Not clear",
                `${count(x.daysDormant, "day")} ago`,
                x.contactableVia.length ? x.contactableVia.map((v) => REACH[v] ?? v).join(" or ")
                  : <span key="b" style={{ color: "var(--danger)" }}>{/do-not-contact/.test(x.blockedReason ?? "") ? "Not contact them: they asked you not to" : "Not contact them: they haven't agreed"}</span>,
                ...(operator ? [`${x.segment}${x.upliftFallback ? ", no holdout data" : ""}${x.expectedValue > 0 ? `, ${money(x.expectedValue)} expected` : ""}`] : []),
              ])}
            />
          </Fold>
        )}

        {data.crossSell.length > 0 && (
          <Fold title="Ideas for past customers" note={count(data.crossSell.length, "person", "people")} hint="What someone who bought one thing often needs next.">
            <Table
              head={["Customer", "Had", "Could offer", "How long ago", "Agreed to messages"]}
              rows={data.crossSell.map((c) => [c.name ?? "Someone new", c.had, c.pitch, count(c.daysSince, "day"), c.contactable ? "Yes" : "No, so don't message them"])}
            />
          </Fold>
        )}

        {data.leadSources.length > 0 && (
          <Fold title="Where leads come from" note={SOURCE_LABEL[data.leadSources[0].source] && data.leadSources[0].leads ? `Most from ${SOURCE_LABEL[data.leadSources[0].source]}` : undefined}
            hint="Which ones turn into bookings, and what each booking cost you. Put in what you pay for each one under Settings.">
            <Table
              head={["From", "Leads", "Booked", "You pay", "Each lead", "Each booking"]}
              rows={data.leadSources.map((x) => [
                SOURCE_LABEL[x.source] ?? x.source, x.leads,
                x.leads ? `${x.booked} (${Math.round((x.booked / x.leads) * 100)}%)` : "0",
                x.spend != null ? money(x.spend) : "Not entered",
                x.costPerLead != null ? money(x.costPerLead) : "",
                x.costPerBooked != null ? <strong key="c">{money(x.costPerBooked)}</strong>
                  : x.spend ? <span key="n" style={{ color: "var(--danger)" }}>No bookings yet</span> : "",
              ])}
            />
          </Fold>
        )}

        {data.byChannel.length > 0 && (
          <Fold title="How customers get in touch" note={data.byChannel.map(([c, n]) => `${SOURCE_LABEL[c] ?? c} ${n}`).join(", ")}>
            <Table head={["How", "Conversations"]} rows={data.byChannel.map(([c, n]) => [SOURCE_LABEL[c] ?? c, n])} />
          </Fold>
        )}

        {data.forms.problems.length > 0 && (
          <Fold title="Fix on your website" note={`${count(data.forms.leadsNotTexted, "lead")} couldn't be texted`}
            hint="The wording beside the phone box on your form doesn't ask for permission properly, so these people were left for your team to call. Settings has wording you can copy.">
            <Table head={["What is missing", "Leads affected"]} rows={data.forms.problems.map(([problem, n]) => [`${problem[0].toUpperCase()}${problem.slice(1)}`, n])} />
          </Fold>
        )}

        {data.sla.totalFirstResponses > 0 && (
          <Fold title="How fast customers get an answer" note={`${lateBy(data.sla.medianSeconds)}, usually`} hint="People who wait often try somebody else.">
            <Ledger of={[
              { label: "Usual wait", value: lateBy(data.sla.medianSeconds), means: "Half of new customers waited less than this." },
              { label: "Answered within a minute", value: `${data.sla.withinTargetPct.toFixed(0)}%`, means: `Of ${count(data.sla.totalFirstResponses, "first reply", "first replies")}.` },
              { label: "Slowest tenth", value: lateBy(data.sla.p90Seconds), means: "One in ten waited longer than this." },
            ]} />
          </Fold>
        )}

        {data.coach.scored > 0 && (
          <Fold title="How conversations end" note={`${data.coach.scored} looked at`}>
            <Ledger of={[
              { label: "Booked", value: data.coach.outcomes.booked },
              { label: "Left their details", value: data.coach.outcomes.lead_captured },
              { label: "Passed to a person", value: data.coach.outcomes.escalated },
              { label: "Still talking", value: data.coach.outcomes.engaged },
              { label: "Went quiet", value: data.coach.outcomes.abandoned },
              { label: "Asked not to be contacted", value: data.optOuts, means: "The assistant won't write to them again." },
            ]} />
            {data.coach.flags.length > 0 && (
              <div style={{ marginTop: 20 }}>
                <Table
                  head={["What went wrong", "How often", "Example"]}
                  rows={data.coach.flags.map((f) => [FLAG_LABEL[f.code] ?? f.code, f.count, <span key="e" style={{ color: "var(--muted)" }}>{f.example}</span>])}
                />
              </div>
            )}
          </Fold>
        )}

        {(data.appointmentsOps.remindersSent > 0 || toMove > 0) && (
          <Fold title="Reminders" note={`${data.appointmentsOps.remindersSent} sent`} hint="They go the day before and on the day. Customers reply C to confirm or R to move it.">
            <Ledger of={[
              { label: "Reminders sent", value: data.appointmentsOps.remindersSent },
              { label: "Confirmed by the customer", value: data.appointmentsOps.confirmedByCustomer },
              { label: "Asked to move", value: toMove },
              { label: "No-shows", value: data.appointmentsOps.noShows },
            ]} />
          </Fold>
        )}

        {(data.alerts.sent + data.alerts.failed + data.alerts.heldForOpening > 0 || data.alerts.problems.length > 0) && (
          <Fold title="Texts to your team" note={data.alerts.failed || data.alerts.problems.length ? "Some didn't arrive" : `${data.alerts.sent} delivered`}
            hint="Sent when a customer needs a person. Emergencies go to whoever is on call, at any hour.">
            <Ledger of={[
              { label: "Delivered", value: data.alerts.sent },
              { label: "Kept until you opened", value: data.alerts.heldForOpening, means: "Not urgent, so nobody was woken." },
              { label: "Didn't arrive", value: data.alerts.failed },
            ]} />
            {data.alerts.problems.length > 0 && (
              <p style={{ color: "var(--danger)", marginTop: 16 }}>
                {operator ? `Not reaching the team: ${data.alerts.problems.join("; ")}.`
                  : "Check that someone in Settings has the right mobile number and alerts on. If they do, tell your contact at Leadgen."}
              </p>
            )}
          </Fold>
        )}

        {data.liftReports.length > 0 && (
          <Fold title="Did your messages bring extra bookings?" note={count(data.liftReports.length, "campaign")}
            hint="Each campaign leaves some people out at random. Comparing the two groups shows what the messages added.">
            <Table
              head={["Campaign", "Messaged", "Left out", "What it added"]}
              rows={data.liftReports.map((x) => [
                x.campaign,
                `${x.treatmentN}, ${(x.treatmentRate * 100).toFixed(1)}% booked`,
                `${x.holdoutN}, ${(x.holdoutRate * 100).toFixed(1)}% booked`,
                <span key="w">{x.enoughData && x.significant ? (x.absoluteLift > 0 ? `About ${count(x.incrementalConversions, "extra booking")}` : "Fewer bookings than leaving them alone") : "Too early to say"}
                  {operator && <span style={{ display: "block", fontSize: 14, color: "var(--muted)" }}>95% CI {(x.ciLow * 100).toFixed(1)} to {(x.ciHigh * 100).toFixed(1)} points</span>}</span>,
              ])}
            />
          </Fold>
        )}

        {operator && (
          <Fold title="Technical, operator only" note="Not shown to owners or staff">
            <Ledger of={[
              { label: "Model cost", value: h.aiCost < 0.01 ? "$0.00" : money(h.aiCost, "USD") },
              { label: "Model runs", value: data.agentRuns, means: `${data.avgLatencyMs} ms on average` },
              { label: "Replies held", value: h.repliesHeld, means: "Stopped by a guardrail" },
              { label: "Conversation score", value: data.coach.averageScore === null ? "None" : `${data.coach.averageScore}/100`, means: "Rules over the transcript" },
              { label: "Pipeline value", value: money(h.pipelineValue), means: "Every lead's estimate, booked or not" },
              { label: "90th percentile first reply", value: data.sla.p90Seconds != null ? `${data.sla.p90Seconds}s` : "None" },
            ]} />
          </Fold>
        )}
      </Section>
    </Shell>
  );
}

/* ── words ──────────────────────────────────────────────────────────────── */

const URGENCY: Record<string, string> = { emergency: "Urgent", this_week: "This week", this_month: "This month", researching: "Just looking" };
const LEAD: Record<string, string> = { new: "New", qualified: "Interested", unqualified: "Not a fit", booked: "Booked", won: "Won", lost: "Lost" };
const REACH: Record<string, string> = { sms: "Text them", email: "Email them", human_call: "Call them", ai_voice: "Have the assistant call them" };

const FLAG_LABEL: Record<string, string> = {
  time_asked_not_offered: "Asked for a time, never offered one",
  no_contact_details: "Ended with no number or email",
  reply_stuck_in_review: "Reply stuck waiting for review",
  escalation_unanswered: "Handed over, nobody replied",
  emergency_not_booked: "Emergency not booked",
  price_not_answered: "Price question not answered",
  slow_first_reply: "Slow first reply",
  went_quiet_no_follow_up: "Went quiet, no follow-up",
  agent_repeated_itself: "Agent repeated itself",
};
