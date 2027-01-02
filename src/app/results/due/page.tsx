import type { Metadata } from "next";
import Link from "next/link";
import { Section } from "@/app/_app/parts";
import { NoBusiness, Shell } from "@/app/_app/Shell";
import { Table } from "@/app/dashboard/Table";
import s from "@/app/_app/app.module.css";
import { pageBusiness } from "@/server/auth/viewer";
import { timezoneFor } from "@/server/features/campaigns";
import { dueBack, type DueBack } from "@/server/features/due-back";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Due back | Leadgen" };

const SHOWN = 50;

export default async function DueBackPage() {
  const b = await pageBusiness("/results/due");
  if (!b) return <NoBusiness />;
  const [{ due, visits, leftOut }, tz] = await Promise.all([dueBack(b.tenant.id), timezoneFor(b.tenant.id)]);
  const day = (d: Date) => d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: tz });
  const left = [
    leftOut.waitingForYou && `${people(leftOut.waitingForYou)} waiting for your reply in the inbox, so answer that first`,
    leftOut.askedNotTo && `${people(leftOut.askedNotTo)} who asked not to be contacted`,
    leftOut.longGone && `${people(leftOut.longGone)} gone so long they have probably gone elsewhere`,
  ].filter(Boolean);

  return (
    <Shell b={b} at="/results/due" title="Due back" sub="Regular customers who are later than usual for their next visit.">
      {due.length === 0 ? (
        <p className={s.notice}>
          <strong>{visits === 0 ? "No past visits yet." : "Nobody is late."}</strong>{" "}
          {visits === 0
            ? "Once bookings have been and gone, this page learns how often each customer comes back."
            : `It has ${visits} past visit${visits === 1 ? "" : "s"} to go on, and only lists someone once it knows how often they, or customers like them, come back.`}
        </p>
      ) : (
        <Section title={people(due.length)} hint="Nothing is sent from here. Get in touch yourself if you think they'd like to hear from you.">
          <Table
            head={["Customer", "Comes for", "Usually", "Last visit", "You can"]}
            rows={due.slice(0, SHOWN).map((d) => [
              name(d),
              d.service,
              d.basis === "theirs" ? `Every ${span(d.usualDays)}` : `Others come every ${span(d.usualDays)}`,
              `${day(d.lastVisit)}, ${span(d.daysSince)} ago`,
              <Reach key="r" d={d} />,
            ])}
          />
          {due.length > SHOWN && <p className={s.hint}>The first {SHOWN} are shown.</p>}
        </Section>
      )}
      {left.length > 0 && <p className={s.hint}>Not listed: {left.join("; ")}.</p>}
      <p className={s.hint}>
        A past booking counts as a visit unless it was cancelled or <Link href="/dashboard">marked as missed</Link>.
        Texts and emails are only offered for people who agreed to them.
      </p>
    </Shell>
  );
}

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
const name = (d: DueBack) => {
  const customer = d.name ?? "Name not known";
  return !d.who ? customer : /^[A-Z]/.test(d.who) ? `${d.who} (${customer})` : `${customer}'s ${d.who}`;
};
/** "9 weeks" reads better than "63 days", and no more exactly than it's known. */
function span(days: number): string {
  const [n, unit] = days < 14 ? [days, "day"] : days < 120 ? [Math.round(days / 7), "week"] : days < 700 ? [Math.round(days / 30.4), "month"] : [Math.round(days / 365), "year"];
  return n === 1 ? unit : `${n} ${unit}s`;
}

function Reach({ d }: { d: DueBack }) {
  if (!d.contactableVia.length) return <>Nothing on file you can use</>;
  const line: React.CSSProperties = { display: "block", padding: "6px 0", whiteSpace: "nowrap" };
  return (
    <div>
      {d.contactableVia.includes("human_call") && <a style={line} href={`tel:${d.phone}`}>Call {d.phone}</a>}
      {d.contactableVia.includes("sms") && <a style={line} href={`sms:${d.phone}`}>Text them</a>}
      {d.contactableVia.includes("email") && <a style={line} href={`mailto:${d.email}`}>Email them</a>}
    </div>
  );
}
