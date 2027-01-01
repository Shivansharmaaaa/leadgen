import Link from "next/link";
import type { Advice } from "@/server/audience/learn";
import { buildPlan, campaignBrief, money, STOP_MULTIPLE, testName, type Brief, type Plan, type Test } from "@/server/audience/plan";
import { KINDS } from "@/server/audience/playbook";
import { FORMATS, recommendedAdConsent, SEEDS } from "@/server/audience/seeds";
import { CSV_HEADER, getAdvice, getBrief, getResults } from "@/server/audience/store";
import { canSuggest } from "@/server/audience/suggest";
import { getTenant } from "@/server/settings";
import { BriefForm, CopyBrief, ListForms, ResultForms, Suggestions } from "./forms";

export const dynamic = "force-dynamic";

const options = (o: Record<string, string>) => Object.entries(o).map(([value, label]) => ({ value, label }));

export default async function AudiencePage() {
  const tenant = await getTenant();
  if (!tenant) {
    return <main style={{ maxWidth: 600, margin: "0 auto", padding: 64 }}><h1>No tenant found</h1>
      <p style={{ color: "var(--muted)" }}>Run <code>npm run seed</code>.</p></main>;
  }
  const currency = tenant.settings?.currency ?? "USD";
  const businessName = tenant.settings?.businessName ?? tenant.name;
  const brief = await getBrief(tenant.id);
  const plan = brief && buildPlan(brief);
  const results = await getResults(tenant.id);
  const advice = brief && plan && await getAdvice(tenant.id, brief, plan, results);

  return (
    <main style={{ maxWidth: 900, margin: "0 auto", padding: "40px 20px 100px", overflowWrap: "anywhere" }}>
      <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
      <h1 style={{ fontSize: 26, margin: "8px 0 2px" }}>Find your customers</h1>
      <p style={{ color: "var(--muted)", margin: "0 0 28px", fontSize: 14 }}>
        {businessName}. Who may buy, where to reach them and what to test. Leadgen plans and measures; you run the ads.
      </p>

      {brief && plan && advice
        ? <Planned brief={brief} plan={plan} advice={advice} currency={currency} older={results.filter((r) => !plan.queue.some((t) => t.id === r.arm)).length} />
        : <Section title="Next step"><Card>Fill in the brief below. It takes about two minutes.</Card></Section>}

      <Section title="Your brief">
        <Card>
          {brief
            ? <details><summary style={{ cursor: "pointer" }}>{brief.sells}: change the brief</summary><div style={{ marginTop: 14 }}><BriefForm brief={brief} kinds={options(KINDS)} currency={currency} /></div></details>
            : <BriefForm brief={null} kinds={options(KINDS)} currency={currency} />}
        </Card>
      </Section>

      {brief && (
        <Section title="Customer lists" hint="A list of people who agreed can help a platform find similar buyers, or leave out people who already bought. Details are scrambled (hashed) before you download them. Anyone who opted out or asked to be erased is left out.">
          <Card>
            <ListForms seeds={options(SEEDS)} wording={recommendedAdConsent(businessName)}
              formats={Object.entries(FORMATS).map(([value, f]) => ({ value, label: f.name }))} />
          </Card>
        </Section>
      )}
    </main>
  );
}

function nextStep(advice: Advice, plan: Plan, brief: Brief, find: (arm: string) => Test, currency: string): [string, string] {
  const spend = money(advice.total, currency);
  switch (advice.status) {
    case "untested":
      return plan.first.tests.length
        ? [`Run ${plan.first.tests.length === 1 ? "one test" : `${plan.first.tests.length} tests`}, ${money(plan.first.total, currency)} in all`,
          `Copy a campaign brief below into the ad platform. ${plan.first.months > 1 ? `At your budget this takes about ${plan.first.months} months. ` : ""}Then add the results here.`]
        : ["Start with the free channels", "Set a monthly budget in the brief when you want to test adverts."];
    case "not_enough":
      return ["Not enough data yet", `There are too few sales to compare tests. Keep the split even, at ${spend} in all for the next month, and add results as they come in.`];
    case "all_stopped":
      return ["Stop and rethink", "Every test has spent enough to show it isn't paying for itself. Don't spend more on these. Look again at the price, the page or the offer, then update the brief."];
    default: {
      const t = find(advice.leader!), row = advice.rows.find((r) => r.arm === advice.leader)!;
      const pays = row.pProfit >= 0.5;
      return [
        !pays ? "Nothing is paying for itself yet" : advice.status === "clear" ? `Put most of the budget into “${t.angle.hook}”` : `“${t.angle.hook}” is ahead, but it isn't certain`,
        pays ? `It runs on ${t.channel.name}. Spend ${spend} next month, split as below. A small share stays on the others in case they improve.`
          : `The best test so far probably costs more than it earns. Hold spending to ${spend} next month while you finish testing.`,
      ];
    }
  }
}

function Planned({ brief, plan, advice, currency, older }: { brief: Brief; plan: Plan; advice: Advice; currency: string; older: number }) {
  const find = (arm: string) => plan.queue.find((t) => t.id === arm)!;
  const [title, detail] = nextStep(advice, plan, brief, find, currency);
  const running = advice.status === "untested"
    ? plan.first.tests.map((test) => ({ test, budget: plan.perTest }))
    : advice.rows.filter((r) => !r.paused).map((r) => ({ test: find(r.arm), budget: r.budget }));
  const channels = [...new Set(running.map((r) => r.test.channelId))];
  const tested = advice.rows.filter((r) => r.spend > 0);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <Section title="Next step">
        <Card accent>
          <div style={{ fontSize: 20, fontWeight: 600 }}>{title}</div>
          <p style={{ margin: "6px 0 0", color: "var(--muted)", fontSize: 14 }}>{detail}</p>
        </Card>
        {plan.cautions.map((c) => <Warn key={c.category}>Special rules for {c.category}: {c.rule}</Warn>)}
        {plan.notes.map((n) => <p key={n} style={small}>{n}</p>)}
      </Section>

      {running.length > 0 && (
        <Section title={advice.status === "untested" ? "First test" : "Next month"}
          hint={`One customer is worth about ${money(plan.worth, currency)} before ads. Stop a test after ${money(plan.perTest, currency)} with no sale: if it were breaking even, that would happen about 1 time in 20.`}>
          <div style={{ display: "grid", gap: 10 }}>
            {running.map(({ test: t, budget }) => (
              <Card key={t.id}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <strong>{t.angle.hook}</strong><span style={{ whiteSpace: "nowrap", color: "var(--accent)", fontWeight: 600 }}>{money(budget, currency)}</span>
                </div>
                <p style={small}>{t.segment.name} · {t.channel.name}</p>
              </Card>
            ))}
          </div>
          <h3 style={{ fontSize: 14, margin: "20px 0 8px" }}>Campaign briefs to copy</h3>
          <div style={{ display: "grid", gap: 10 }}>
            {channels.map((id) => {
              const mine = running.filter((r) => r.test.channelId === id);
              return <CopyBrief key={id} name={mine[0].test.channel.name} text={campaignBrief(brief, plan, mine, currency)} />;
            })}
          </div>
        </Section>
      )}

      {running.length > 0 && (
        <Section title="Results" hint="Count sales from your own orders or bookings where you can: ad platforms tend to claim sales that would have happened anyway. Wait for late sales before judging a test.">
          {tested.length > 0 && (
            <div style={{ display: "grid", gap: 10, marginBottom: 16 }}>
              {tested.map((r) => {
                const t = find(r.arm);
                return (
                  <Card key={r.arm}>
                    <strong>{t.angle.hook}</strong> <span style={{ fontSize: 13, color: r.paused ? "var(--danger)" : "var(--muted)" }}>{r.paused ? "Stop this one" : `${Math.round(r.pProfit * 100)}% chance it pays for itself`}</span>
                    <p style={small}>{t.segment.name} · {t.channel.name}</p>
                    <p style={{ margin: "8px 0 0", fontSize: 14 }}>
                      Spent {money(r.spend, currency)} · {r.clicks} clicks · {r.leads} enquiries · <strong>{r.sales} sales</strong> · {r.profit < 0 ? "lost" : "made"} about {money(Math.abs(r.profit), currency)} after ads
                    </p>
                  </Card>
                );
              })}
            </div>
          )}
          {older > 0 && <p style={small}>{older} earlier result{older === 1 ? " belongs" : "s belong"} to a different brief and {older === 1 ? "isn't" : "aren't"} counted.</p>}
          <Card>
            <ResultForms currency={currency} today={today} csvHeader={CSV_HEADER} example={`${running[0].test.id},2026-12-01,2026-12-14,${plan.perTest},120,8,4,${Math.round(brief.price * 4)}`}
              tests={[...running.map((r) => r.test), ...plan.queue.filter((t) => !running.some((r) => r.test.id === t.id))].map((t) => ({ value: t.id, label: testName(t) }))} />
            <p style={small}>Entering the same test and dates again replaces them. Zeros remove them.</p>
          </Card>
        </Section>
      )}

      <Section title="Who may buy" hint="These are ideas to test, not facts about real people. Each describes a situation someone buys in.">
        <div style={{ display: "grid", gap: 10 }}>
          {plan.segments.map((s) => (
            <details key={s.id} style={{ ...card }}>
              <summary style={{ cursor: "pointer" }}><strong>{s.name}</strong> <span style={{ color: "var(--muted)", fontSize: 14 }}>{s.situation}</span></summary>
              <dl style={{ fontSize: 14, margin: "12px 0 0", display: "grid", gap: 10 }}>
                <Fact name="What sets it off">{s.trigger}</Fact>
                <Fact name="What holds them back">{s.objections.join(" · ")}</Fact>
                <Fact name="Words they may use">{s.words.join(", ")}</Fact>
                {s.plays.map(({ id, channel: c }) => (
                  <Fact key={id} name={`${c.name}${c.paid ? "" : " (free)"}`}>
                    {c.method} {c.why} <span style={{ color: "var(--muted)" }}>Measure: {c.signal} [{c.source}]</span>
                  </Fact>
                ))}
                <Fact name="Advert ideas">{s.angles.map((a) => <span key={a.id} style={{ display: "block" }}>“{a.hook}”: {a.show}</span>)}</Fact>
                <Fact name="Creator to look for">{s.creator}</Fact>
              </dl>
            </details>
          ))}
        </div>
        {canSuggest() && <Suggestions names={Object.fromEntries(plan.segments.map((s) => [s.id, s.name]))} />}
      </Section>

      <Section title="Before you write an advert">
        <Card><ol style={{ margin: 0, paddingLeft: 20, fontSize: 14, display: "grid", gap: 6 }}>{plan.listening.steps.map((s) => <li key={s}>{s}</li>)}</ol></Card>
        <p style={small}>Playbook {plan.version}. Codes like [R2] point to sections of docs/AUDIENCE_RESEARCH.md. A test stops at {STOP_MULTIPLE} times what a customer is worth.</p>
      </Section>
    </>
  );
}

/* ── pieces ─────────────────────────────────────────────────────────────── */

const card: React.CSSProperties = { padding: "14px 16px", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius)" };
const small: React.CSSProperties = { color: "var(--muted)", fontSize: 13, margin: "6px 0 0" };

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 36 }}>
      <h2 style={{ fontSize: 15, textTransform: "uppercase", letterSpacing: 0.6, color: "var(--muted)", marginBottom: 8 }}>{title}</h2>
      {hint && <p style={{ color: "var(--muted)", fontSize: 13, margin: "0 0 12px" }}>{hint}</p>}
      {children}
    </section>
  );
}

function Card({ accent, children }: { accent?: boolean; children: React.ReactNode }) {
  return <div style={{ ...card, ...(accent ? { borderColor: "var(--accent)" } : {}) }}>{children}</div>;
}

function Warn({ children }: { children: React.ReactNode }) {
  return <p style={{ margin: "10px 0 0", padding: "10px 14px", border: "1px solid var(--warn)", borderRadius: "var(--radius)", color: "var(--warn)", fontSize: 14 }}>{children}</p>;
}

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return <div><dt style={{ color: "var(--muted)", fontSize: 12 }}>{name}</dt><dd style={{ margin: 0 }}>{children}</dd></div>;
}
