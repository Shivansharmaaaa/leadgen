import Link from "next/link";
import type { Advice } from "@/server/audience/learn";
import { buildPlan, campaignBrief, money, STOP_MULTIPLE, testName, testTitle, type Brief, type Plan, type Test } from "@/server/audience/plan";
import { KINDS } from "@/server/audience/playbook";
import { FORMATS, recommendedAdConsent, SEEDS } from "@/server/audience/seeds";
import { getOwnJobs, MIN_GROUP, SITUATIONS, type OwnJobs } from "@/server/audience/own";
import { MAX_BYTES, ORDERS_HEADER } from "@/server/audience/orders";
import { readyToBuy, SIGNS, type Ready } from "@/server/audience/ready";
import { CSV_HEADER, getAdvice, getBrief, loadResults } from "@/server/audience/store";
import { canSuggest } from "@/server/audience/suggest";
import { AccountBar } from "@/app/account/AccountBar";
import { pageBusiness } from "@/server/auth/viewer";
import { BriefForm, CopyBrief, ListForms, OrdersForm, ResultForms, Suggestions } from "./forms";

export const dynamic = "force-dynamic";

/** By three weeks nearly all sales from an advert have usually come in. */
const LATE = 21 * 86400_000;

const options = (o: Record<string, string>) => Object.entries(o).map(([value, label]) => ({ value, label }));

export default async function AudiencePage() {
  const b = await pageBusiness("/audience", "owner");
  if (!b) {
    return <main style={{ maxWidth: 600, margin: "0 auto", padding: 64 }}><h1>No tenant found</h1>
      <p style={{ color: "var(--muted)" }}>Run <code>npm run seed</code>.</p></main>;
  }
  const { tenant } = b;
  const currency = tenant.settings?.currency ?? "USD";
  const businessName = tenant.settings?.businessName ?? tenant.name;
  const brief = await getBrief(tenant.id);
  const own = brief && await getOwnJobs(tenant.id, brief);
  const plan = brief && buildPlan(brief, own?.evidence);
  const { current, other } = await loadResults(tenant.id, brief);
  const results = plan ? current.filter((r) => plan.queue.some((t) => t.id === r.arm)) : [];
  const now = Date.now();
  // Entered before late sales could have come in, and old enough that they now have.
  const stale = results.filter((r) => r.entered - Date.parse(r.end) < LATE && now - Date.parse(r.end) >= LATE).length;
  const advice = brief && plan && await getAdvice(tenant.id, brief, plan, results);
  const ready = await readyToBuy(tenant.id);

  return (
    <main style={{ maxWidth: 900, margin: "0 auto", padding: "40px 20px 100px", overflowWrap: "anywhere" }}>
      <AccountBar viewer={b.viewer} current={tenant.slug} />
      <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
      <h1 style={{ fontSize: 26, margin: "8px 0 2px" }}>Find your customers</h1>
      <p style={{ color: "var(--muted)", margin: "0 0 28px", fontSize: 14 }}>
        {businessName}. Who is ready now, who may buy next, where to reach them and what to test. Leadgen plans and measures; you run the ads.
      </p>

      <ReadyNow people={ready.people} total={ready.total} timeZone={tenant.timezone} />
      {brief?.kind !== "local_service" && (
        <details style={{ ...card, marginTop: -18, marginBottom: 28 }}>
          <summary style={{ cursor: "pointer" }}>Sell online? Add your shop's orders</summary>
          <p style={small}>They show who is due to order again, who bought once and who has gone quiet. Adding the same file twice changes nothing. A marketing tick in the file isn't recorded as agreement to messages.</p>
          <OrdersForm header={ORDERS_HEADER} maxBytes={MAX_BYTES} />
        </details>
      )}

      {brief && plan && advice
        ? <Planned brief={brief} plan={plan} advice={advice} currency={currency} own={own} stale={stale} older={other + current.length - results.length} />
        : <Section title="Next step"><Card>Fill in the brief below. It takes about two minutes.</Card></Section>}

      <Section title="Your brief">
        <Card>
          <BriefForm brief={brief} kinds={options(KINDS)} currency={currency} />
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
  if (advice.status !== "untested" && !brief.monthlyBudget) {
    return ["No ad budget set", "Your results are kept below. Set a monthly budget in the brief to see how to split it."];
  }
  const live = advice.rows.filter((r) => r.spend && !r.paused), stopped = advice.rows.filter((r) => r.paused).length;
  switch (advice.status) {
    case "untested":
      return plan.first.tests.length
        ? [`Run ${plan.first.tests.length === 1 ? "one test" : `${plan.first.tests.length} tests`}, ${money(plan.first.total, currency)} in all`,
          `Copy a campaign brief below into the ad platform. ${plan.first.months > 1 ? `At ${money(brief.monthlyBudget, currency)} a month this takes about ${plan.first.months} months. ` : ""}Then add the results here.`]
        : ["Start with the free channels", "Look under Who may buy for the ones marked free. Set a monthly budget in the brief when you want to test adverts."];
    case "not_enough":
      return ["Keep testing: too few sales to compare yet", `Spend ${spend} next month on the tests below. That is only what the tests still need. Then add the results.`];
    case "waiting":
      return ["Hold spending and wait for late sales",
        "These tests have spent their test money without a sale, but some sales arrive weeks later. Three weeks after the last advert ran, enter the same dates again with the latest numbers, even if nothing changed."];
    case "next_ideas":
      return [`Stop ${stopped === 1 ? "that test" : "those tests"} and try the next idea`,
        `${stopped === 1 ? "It has" : "They have"} spent enough to show ${stopped === 1 ? "it isn't" : "they aren't"} paying. ` +
        (stopped >= 3 ? `${stopped} ideas have now failed, so check the price, the page and how quickly enquiries are answered before spending more. ` : "") +
        `If you go on, spend ${spend} on what is below.`];
    case "all_stopped":
      return ["Stop and rethink", "Every test has spent enough to show it isn't paying for itself. Don't spend more on these. Look again at the price, the page or the offer, then update the brief."];
    default: {
      const t = find(advice.leader!), row = advice.rows.find((r) => r.arm === advice.leader)!;
      const pays = row.pProfit >= 0.5, clear = advice.status === "clear", name = `“${testTitle(t)}”`;
      return [
        !pays ? "Nothing is paying for itself yet"
          : live.length === 1 ? (clear ? `${name} is paying for itself` : `${name} looks like paying for itself, but it isn't certain`)
          : clear ? `Put most of the budget into ${name}` : `${name} is ahead, but it isn't certain`,
        pays ? `${t.channel.noCopy ? "" : `It runs on ${t.channel.name}. `}Spend ${spend} next month${advice.rows.filter((r) => r.budget > 0).length > 1 ? ", split as below. A share goes to the others, in case one turns out better." : "."}`
          : `The best test so far probably costs more than it earns. Hold spending to ${spend} next month while you finish testing.`,
      ];
    }
  }
}

function Planned({ brief, plan, advice, currency, own, stale, older }: { brief: Brief; plan: Plan; advice: Advice; currency: string; own: OwnJobs | null; stale: number; older: number }) {
  const find = (arm: string) => plan.queue.find((t) => t.id === arm)!;
  const [title, detail] = nextStep(advice, plan, brief, find, currency);
  const running = advice.status === "untested"
    ? plan.first.tests.map((test) => ({ test, budget: plan.perTest }))
    : advice.rows.filter((r) => r.budget > 0).map((r) => ({ test: find(r.arm), budget: r.budget }));
  const channels = [...new Set(running.map((r) => r.test.channelId))];
  const tested = advice.rows.filter((r) => r.spend > 0);
  const sales = brief.kind === "local_service" ? "Bookings won" : "Sales";
  const listed = [...running.map((r) => r.test), ...plan.queue.filter((t) => !running.some((r) => r.test.id === t.id))];
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <Section title="Next step">
        <Card accent>
          <h3 id="next-step" tabIndex={-1} style={{ fontSize: 20, fontWeight: 600, margin: 0, outline: "none", scrollMarginTop: 80 }}>{title}</h3>
          <p style={{ margin: "6px 0 0", color: "var(--muted)", fontSize: 14 }}>{detail}</p>
        </Card>
        {plan.cautions.map((c) => <Warn key={c.category}>Special rules for {c.category}: {c.rule}</Warn>)}
        {(advice.status === "untested" || advice.status === "not_enough") && plan.notes.map((n) => <p key={n} style={small}>{n}</p>)}
      </Section>

      {brief.kind !== "online_store" && <Own own={own} brief={brief} currency={currency} />}

      {running.length > 0 && (
        <Section title={advice.status === "untested" ? "First test" : "Next month"}
          hint={`One customer is worth about ${money(plan.worth, currency)} before ads. Stop a test after ${money(plan.perTest, currency)} with no sale: if it were breaking even, that would happen about 1 time in 20.`}>
          <div style={{ display: "grid", gap: 10 }}>
            {running.map(({ test: t, budget }) => (
              <Card key={t.id}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <strong>{testTitle(t)}</strong><span style={{ whiteSpace: "nowrap", color: "var(--accent)", fontWeight: 600 }}>{money(budget, currency)}</span>
                </div>
                <p style={small}>{under(t)}</p>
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

      {(running.length > 0 || tested.length > 0) && (
        <Section title="Results" hint="Count sales from your own orders or bookings where you can: ad platforms tend to claim sales that would have happened anyway. Wait for late sales before judging a test.">
          {tested.length > 0 && (
            <div style={{ display: "grid", gap: 10, marginBottom: 16 }}>
              {tested.map((r) => {
                const t = find(r.arm);
                return (
                  <Card key={r.arm}>
                    <strong>{testTitle(t)}</strong> <span style={{ fontSize: 13, color: r.paused ? "var(--danger)" : "var(--muted)" }}>{r.paused ? "Stop this one" : r.waiting ? "Waiting for late sales" : `${Math.round(r.pProfit * 100)}% chance it pays for itself`}</span>
                    <p style={small}>{under(t)}</p>
                    <p style={{ margin: "8px 0 0", fontSize: 14 }}>
                      Spent {money(r.spend, currency)} · {r.clicks} click{r.clicks === 1 ? "" : "s"} · {r.leads} enquir{r.leads === 1 ? "y" : "ies"} · <strong>{r.sales} {sales.toLowerCase()}</strong> · {r.profit < 0 ? "lost" : "made"} about {money(Math.abs(r.profit), currency)} after ads{brief.orders > 1 ? ", counting expected repeat orders" : ""}
                    </p>
                  </Card>
                );
              })}
            </div>
          )}
          {older > 0 && <p style={small}>{older} earlier result{older === 1 ? " belongs" : "s belong"} to something else you sold and {older === 1 ? "isn't" : "aren't"} counted. Put the old words back under What you sell to see {older === 1 ? "it" : "them"}.</p>}
          {stale > 0 && <p role="note" style={{ ...small, color: "var(--warn)" }}>{stale} result{stale === 1 ? " was" : "s were"} entered soon after the adverts ran. Enter the same dates again with the latest numbers, so late sales count.</p>}
          <Card>
            <ResultForms currency={currency} today={today} csvHeader={CSV_HEADER} sales={sales} example={`${listed[0].id},2026-12-01,2026-12-14,${plan.perTest},120,8,4,${Math.round(brief.price * 4)}`}
              tests={listed.map((t) => ({ value: t.id, label: testName(t) }))} />
            <p style={small}>Entering the same test and dates again replaces them. Zeros remove them.</p>
          </Card>
        </Section>
      )}

      <Section title="Who may buy" hint="These are ideas to test, not facts about real people. Each describes a situation someone buys in.">
        <div style={{ display: "grid", gap: 10 }}>
          {plan.segments.map((s) => (
            <details key={s.id} style={{ ...card }}>
              <summary style={{ cursor: "pointer" }}><strong>{s.name}</strong> <span style={{ color: "var(--muted)", fontSize: 14 }}>{s.situation}{s.plays.every((p) => !p.channel.paid) ? " Free to reach." : ""}</span></summary>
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
        {plan.places.length > 0 && (
          <Card>
            <strong>Where to meet them, for free</strong>
            <ul style={{ margin: "8px 0 0", paddingLeft: 20, fontSize: 14, display: "grid", gap: 6 }}>{plan.places.map((p) => <li key={p}>{p}</li>)}</ul>
            <p style={small}>Our suggestions, not research. If anyone is paid for an introduction, put it in writing and have them tell the customer.</p>
          </Card>
        )}
        {canSuggest() && <Suggestions names={Object.fromEntries(plan.segments.map((s) => [s.id, s.name]))} />}
      </Section>

      <Section title="Before you write an advert">
        <Card><ol style={{ margin: 0, paddingLeft: 20, fontSize: 14, display: "grid", gap: 6 }}>{plan.listening.steps.map((s) => <li key={s}>{s}</li>)}</ol></Card>
        <p style={small}>Playbook {plan.version}. Codes like [R2] point to sections of docs/AUDIENCE_RESEARCH.md. A test stops at {STOP_MULTIPLE} times what a customer is worth.</p>
      </Section>
    </>
  );
}

const under = (t: Test) => (t.channel.noCopy ? "Google writes the advert and you pay per lead" : `${t.segment.name} · ${t.channel.name}`);

/** People already in the records who look ready to buy. This page contacts nobody. */
function ReadyNow({ people, total, timeZone }: { people: Ready[]; total: number; timeZone: string }) {
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone });
  return (
    <Section title="Ready to buy now" hint={`People who already came to you, strongest sign first. ${total > people.length ? `The top ${people.length} of ${total}. ` : ""}Nobody is contacted from this page.`}>
      {people.length === 0 && <Card>Nobody stands out right now. This fills up as enquiries, visits, finished bookings and shop orders are recorded in Leadgen.</Card>}
      <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
        {people.map((p) => (
          <li key={p.contactId}>
            <Card>
              <strong>{p.name}</strong>
              {p.phone && p.phone !== p.name && p.reach.person && <span style={{ color: "var(--muted)", fontSize: 14 }}> · {p.phone}</span>}
              {p.signs.map((s) => (
                <p key={s.id} style={{ margin: "6px 0 0", fontSize: 14 }}>{SIGNS[s.id].name}, {date.format(s.at)}<span style={{ color: "var(--muted)" }}> · {s.detail}</span></p>
              ))}
              <p style={small}>
                {p.conversationId && <><Link href={`/inbox?c=${p.conversationId}`} style={{ color: "var(--accent)" }}>Answer them in the inbox</Link>. </>}
                {p.reach.ai.length ? `They agreed to ${p.reach.ai.join(" and ")} messages, so the assistant may write. ` : "The assistant may not write first: no agreement to messages is recorded. "}
                {p.reach.person}
              </p>
            </Card>
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** What the business's own bookings say, or how close it is to having enough to say. */
function Own({ own, brief, currency }: { own: OwnJobs | null; brief: Brief; currency: string }) {
  if (!own) {
    return (
      <Section title="Your own bookings">
        <p style={{ ...small, margin: 0 }}>Once {MIN_GROUP} customers have a completed booking in Leadgen, this shows who really buys and the plan starts from that. Mark finished bookings as done on the dashboard.</p>
      </Section>
    );
  }
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const jobs = (n: number) => `${n} booking${n === 1 ? "" : "s"}`;
  const usually = (v: number | null) => (v ? `, usually about ${money(v, currency)}` : "");
  const far = own.typicalValue && Math.abs(Math.log(own.typicalValue / brief.price)) > Math.log(1.25);
  return (
    <Section title="Your own bookings" hint={`From ${own.enquiries} enquir${own.enquiries === 1 ? "y" : "ies"} and ${own.completed} completed bookings in the past year. Groups of fewer than ${MIN_GROUP} customers are left out. Values are Leadgen's estimates, not invoices.`}>
      <Card>
        <dl style={{ fontSize: 14, margin: 0, display: "grid", gap: 12 }}>
          {own.situations.length > 0 && <Fact name="Why they bought">{own.situations.map((s) => <Line key={s.id}>{SITUATIONS[s.id]}: {jobs(s.jobs)}{usually(s.value)}</Line>)}</Fact>}
          {own.services.length > 0 && <Fact name="What they bought">{own.services.map((s) => <Line key={s.name}>{s.name}: {jobs(s.jobs)}{usually(s.value)}</Line>)}</Fact>}
          {own.servicesHidden && <Fact name="What they bought">Not shown, because it could reveal something private about your customers.</Fact>}
          {own.sources.length > 0 && <Fact name="Where they came from">{own.sources.map((s) => (
            <Line key={s.id}>{s.name}: {jobs(s.jobs)} from {s.enquiries} enquiries{s.costPerJob ? `, about ${money(s.costPerJob, currency)} a booking at your current monthly spend` : ""}</Line>))}</Fact>}
          {own.outsideHours !== null && <Fact name="When they got in touch">{pct(own.outsideHours)} of the bookings began with an enquiry outside your opening hours.{own.outsideHours >= 0.25 ? " Run adverts then too, if you can take the work." : ""}</Fact>}
          {own.repeat !== null && <Fact name="Who came back">{own.repeat} customers booked more than once. Asking past customers who agreed to hear from you costs nothing.</Fact>}
          {own.closeRate !== null && own.enquiryWorth !== null && <Fact name="What an enquiry is worth">About {pct(own.closeRate)} become completed bookings, so paying more than {money(own.enquiryWorth, currency)} for one loses money.</Fact>}
        </dl>
      </Card>
      {far && <p style={{ ...small, color: "var(--warn)" }}>Your completed bookings are usually about {money(own.typicalValue!, currency)}, but the brief says {money(brief.price, currency)}. Every budget below depends on this, so check it. If the plan is for one kind of work, name it under What you sell.</p>}
    </Section>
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

function Line({ children }: { children: React.ReactNode }) {
  return <span style={{ display: "block" }}>{children}</span>;
}
