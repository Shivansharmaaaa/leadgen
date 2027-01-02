import Link from "next/link";
import { getResults, type CampaignResult } from "@/server/queries/results";
import { SOURCE_LABEL } from "@/server/queries/source-roi";
import { AccountBar } from "@/app/account/AccountBar";
import { pageBusiness } from "@/server/auth/viewer";
import { PrintButton } from "./PrintButton";

export const dynamic = "force-dynamic";

/** On paper: dark ink on white, no controls, no card split across pages. */
const PRINT = `@media print {
  :root { --bg: #fff; --panel: #fff; --panel-2: #fff; --border: #bbb; --text: #111; --muted: #444; --accent: #14532d; --warn: #7c2d12; }
  .no-print { display: none !important; }
  main { padding: 0 !important; max-width: none !important; }
  section, .card { break-inside: avoid; }
}`;

export default async function ResultsPage() {
  const b = await pageBusiness("/results");
  const r = b && await getResults(b.tenant.slug, 30);
  if (!r) {
    return <main style={{ maxWidth: 600, margin: "0 auto", padding: 64 }}><h1>No business found</h1>
      <p><Link href="/setup" style={{ color: "var(--accent)" }}>Set one up</Link></p></main>;
  }
  const day = (d: Date) => d.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: r.timezone });
  const { estimate: e, booked } = r;
  const fellThrough = [booked.cancelled && `${booked.cancelled} cancelled`, booked.noShow && `${booked.noShow} no-show`].filter(Boolean).join(", ");

  return (
    <main style={{ maxWidth: 900, margin: "0 auto", padding: "40px 20px 100px" }}>
      <style>{PRINT}</style>
      <AccountBar viewer={b.viewer} current={b.tenant.slug} />
      <div className="no-print" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
        <PrintButton />
      </div>
      <h1 style={{ fontSize: 26, margin: "8px 0 2px", overflowWrap: "anywhere" }}>{r.tenant.settings?.businessName ?? r.tenant.name}</h1>
      <p style={{ color: "var(--muted)", margin: "0 0 24px", fontSize: 14 }}>What the AI front desk did, {day(r.since)} to {day(r.until)}</p>
      {r.demo && (
        <p style={{ padding: "12px 16px", margin: "0 0 24px", borderRadius: "var(--radius)", border: "2px solid var(--warn)", color: "var(--warn)", fontSize: 14 }}>
          <strong>Demo data.</strong> This is a made-up business. These are not a real customer&apos;s results.
        </p>
      )}

      <Section title={`Last ${r.days} days`}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
          <Stat label="Conversations handled" value={r.conversationsHandled} hint="Customers the AI replied to" />
          <Stat label="Leads captured" value={r.leadsCaptured} />
          <Stat label="Bookings made by the AI" value={booked.standing} hint={fellThrough ? `Not counting ${fellThrough}` : undefined} />
          <Stat label="Answered outside opening hours" value={r.outsideHours ?? "—"}
            hint={r.outsideHours === null ? "Opening hours aren't set" : "Part of the conversations handled"} />
          <Stat label="Handed to a person" value={r.handovers} hint="Conversations the AI passed to the team" />
        </div>
        {r.testCallsLeftOut > 0 && <p style={note}>{r.testCallsLeftOut} test call{r.testCallsLeftOut === 1 ? "" : "s"} from the voice page left out.</p>}
      </Section>

      {r.leadSources.length > 0 && (
        <Section title="Where the leads came from">
          <ul className="card" style={{ ...card, listStyle: "none", margin: 0, lineHeight: 1.9 }}>
            {r.leadSources.map((s) => (
              <li key={s.source} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <span>{SOURCE_LABEL[s.source] ?? s.source}</span><strong>{s.leads}</strong>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Estimated value of those bookings">
        <div className="card" style={card}>
          <div style={{ fontSize: 26, fontWeight: 600 }}>
            {e.total === null ? "Not enough data yet"
              : `About ${new Intl.NumberFormat("en-US", { style: "currency", currency: e.currency, maximumFractionDigits: 0 }).format(e.total)}`}
          </div>
          <p style={{ ...note, marginBottom: 0 }}>
            {e.total === null
              ? e.jobs ? "None of the bookings the AI made has an estimated value." : "The AI hasn't made a booking in this period."
              : `An estimate, not revenue. It adds up the rough value noted from each conversation, for ${e.jobsWithEstimate} of the ${e.jobs} booking${e.jobs === 1 ? "" : "s"} made by the AI. ` +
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
    </main>
  );
}

function Campaign({ c }: { c: CampaignResult }) {
  const points = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n * 100).toFixed(1)}`;
  const range = `95% confidence interval ${points(c.ciLow)} to ${points(c.ciHigh)} percentage points`;
  return (
    <div className="card" style={{ ...card, marginBottom: 10 }}>
      <strong style={{ overflowWrap: "anywhere" }}>{c.campaign}</strong>
      <div style={{ fontSize: 13, color: "var(--muted)", margin: "2px 0 8px" }}>{c.treatmentN} contacted, {c.holdoutN} not contacted</div>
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

const card: React.CSSProperties = {
  padding: "16px 18px", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius)", fontSize: 14,
};
const note: React.CSSProperties = { color: "var(--muted)", fontSize: 13, margin: "10px 0" };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 32 }}>
      <h2 style={{ fontSize: 15, textTransform: "uppercase", letterSpacing: 0.6, color: "var(--muted)", margin: "0 0 10px" }}>{title}</h2>
      {children}
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="card" style={card}>
      <div style={{ fontSize: 26, fontWeight: 600 }}>{value}</div>
      <div style={{ fontSize: 13, color: "var(--muted)", marginTop: 4 }}>{label}</div>
      {hint && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{hint}</div>}
    </div>
  );
}
