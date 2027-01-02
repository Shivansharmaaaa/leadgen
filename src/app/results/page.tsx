import Link from "next/link";
import { getResults, type CampaignResult } from "@/server/queries/results";
import { SOURCE_LABEL } from "@/server/queries/source-roi";
import { Ledger, Section } from "../_app/parts";
import { NoBusiness, Shell } from "../_app/Shell";
import s from "../_app/app.module.css";
import { pageBusiness } from "@/server/auth/viewer";
import { PrintButton } from "./PrintButton";

export const dynamic = "force-dynamic";

/** On paper: no controls, and no figure split across pages. */
const PRINT = `@media print {
  .no-print { display: none !important; }
  section, .card { break-inside: avoid; }
}`;

export default async function ResultsPage() {
  const b = await pageBusiness("/results");
  const r = b && await getResults(b.tenant.slug, 30);
  if (!r) return <NoBusiness />;
  const day = (d: Date) => d.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: r.timezone });
  const { estimate: e, booked } = r;
  const fellThrough = [booked.cancelled && `${booked.cancelled} cancelled`, booked.noShow && `${booked.noShow} no-show`].filter(Boolean).join(", ");

  return (
    <Shell b={b} at="/results" title="Results" sub={`${r.tenant.settings?.businessName ?? r.tenant.name}, ${day(r.since)} to ${day(r.until)}`} beside={<PrintButton />}>
      <style>{PRINT}</style>
      {r.demo && <p className={s.notice}><strong>Demo data.</strong> This is a made-up business. These are not a real customer&apos;s results.</p>}

      <Section title={`Last ${r.days} days`}>
        <Ledger of={[
          { label: "Customers answered", value: r.conversationsHandled, means: "They wrote or called, and the assistant replied." },
          { label: "New leads", value: r.leadsCaptured, means: "People who wanted something, with their details saved." },
          { label: "Bookings made by the assistant", value: booked.standing, means: fellThrough ? `Not counting ${fellThrough}.` : "Still standing." },
          { label: "Answered while you were closed", value: r.outsideHours ?? "Not known", means: r.outsideHours === null ? "Add your opening hours in Settings to see this." : "Part of the customers answered." },
          { label: "Passed to a person", value: r.handovers, means: "Conversations the assistant handed to your team." },
        ]} />
        {r.testCallsLeftOut > 0 && <p className={s.hint}>{r.testCallsLeftOut} test call{r.testCallsLeftOut === 1 ? "" : "s"} left out.</p>}
      </Section>

      <p className="no-print"><Link className={s.quiet} href="/results/why">See why people didn&apos;t book</Link></p>

      {r.leadSources.length > 0 && (
        <Section title="Where the leads came from">
          <ul className="card" style={{ listStyle: "none", margin: 0, padding: 0, maxWidth: 460 }}>
            {r.leadSources.map((x) => (
              <li key={x.source} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                <span>{SOURCE_LABEL[x.source] ?? x.source}</span><strong>{x.leads}</strong>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Estimated value of those bookings">
        <div className="card" style={card}>
          <div className={s.number}>
            {e.total === null ? "Not enough data yet"
              : `About ${new Intl.NumberFormat("en-US", { style: "currency", currency: e.currency, maximumFractionDigits: 0 }).format(e.total)}`}
          </div>
          <p style={{ ...note, marginBottom: 0 }}>
            {e.total === null
              ? e.jobs ? "None of the bookings the assistant made has an estimated value." : "The assistant hasn't made a booking in this period."
              : `An estimate, not revenue. It adds up the rough value noted from each conversation, for ${e.jobsWithEstimate} of the ${e.jobs} booking${e.jobs === 1 ? "" : "s"} made by the assistant. ` +
                `${e.jobsWithEstimate < e.jobs ? "Bookings with no estimate count as zero. " : ""}What was invoiced may differ.`}
          </p>
        </div>
      </Section>

      <Section title="Did the campaigns bring extra bookings?">
        <p style={{ ...note, marginTop: 0 }}>
          Each campaign leaves a random group uncontacted. The difference in bookings between the two groups is what the messages added.
        </p>
        {r.campaigns.length === 0
          ? <div className="card" style={card}>{r.campaignsRun ? "Not enough data yet: no campaign has both a contacted and an uncontacted group." : `No campaigns started in the last ${r.days} days.`}</div>
          : r.campaigns.map((c) => <Campaign key={c.campaign} c={c} />)}
      </Section>
    </Shell>
  );
}

function Campaign({ c }: { c: CampaignResult }) {
  const points = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n * 100).toFixed(1)}`;
  const range = `95% confidence interval ${points(c.ciLow)} to ${points(c.ciHigh)} percentage points`;
  return (
    <div className="card" style={{ ...card, marginBottom: 10 }}>
      <strong style={{ overflowWrap: "anywhere" }}>{c.campaign}</strong>
      <div style={{ color: "var(--muted)", margin: "2px 0 8px" }}>{c.treatmentN} contacted, {c.holdoutN} not contacted</div>
      {!c.enoughData ? (
        <div>Not enough data yet.
          <p style={{ ...note, marginBottom: 0 }}>The groups or the number of bookings are too small to tell the campaign&apos;s effect from chance. {range}.</p></div>
      ) : (
        <div>
          Booked: {(c.treatmentRate * 100).toFixed(1)}% of those contacted, {(c.holdoutRate * 100).toFixed(1)}% of those not.
          <div style={{ fontWeight: 600, marginTop: 4 }}>Difference {points(c.absoluteLift)} points</div>
          <p style={{ ...note, marginBottom: 0 }}>{range}. {c.significant
            ? `The campaign raised bookings: about ${c.incrementalConversions} extra.`
            : c.ciHigh < 0 ? "Those contacted booked less often."
            : "That range includes zero, so an effect isn't proven yet."}</p>
        </div>
      )}
    </div>
  );
}

const card: React.CSSProperties = { lineHeight: 1.5 };
const note: React.CSSProperties = { maxWidth: "46em", color: "var(--muted)", margin: "10px 0", lineHeight: 1.5 };
