import Link from "next/link";
import { allowedPlays, contactRoute } from "@/server/marketing/contact";
import { ENOUGH, LOST_REASONS, pickBatch, predict, recommendPlay, seeded, WAIT_DAYS, whatItLearned, type BatchPick, type LostReason, type Model, type PlayModel } from "@/server/marketing/learn";
import { PLAYS } from "@/server/marketing/plays";
import { SIGNAL_KIND_KEYS, SIGNAL_KINDS, TRADES, TRADE_KEYS } from "@/server/marketing/signals";
import { httpUrl } from "@/server/marketing/sources";
import { loadProspects, playSignals, type Prospect } from "@/server/marketing/store";
import { pageOperator } from "@/server/auth/viewer";
import { saveOutcome } from "./actions";
import { PlayPanel } from "./PlayPanel";
import { SignalForm } from "./SignalForm";

export const dynamic = "force-dynamic";

const BATCH = 10;
const STATUS: Record<string, string> = {
  new: "Not contacted", contacted: "Contacted", replied: "Replied", demo: "Demo", won: "Won", lost: "Lost", do_not_contact: "Do not contact",
};

export default async function ProspectsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await pageOperator("/prospects");
  const q = await searchParams;
  const param = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : "");
  const [trade, city, status] = [param("trade"), param("city"), param("status")];

  const { all, open, examples, model, plays, waiting } = await loadProspects();
  const matches = (p: Prospect) => (!trade || p.trades.some((t) => t === trade)) && (!city || p.row.city === city);
  // One draw a day: recording an outcome shouldn't reshuffle the list under your thumb.
  const batch = pickBatch(open.filter(matches), model, BATCH, seeded(today()));
  const listed = status ? all.filter((p) => matches(p) && p.state.status === status) : [];
  const cities = [...new Set(all.flatMap((p) => p.row.city ?? []))].sort();
  const learned = whatItLearned(examples, model);
  const lost = Object.entries(LOST_REASONS)
    .map(([key, label]) => [label, all.filter((p) => !p.blocked && p.state.status === "lost" && p.state.reason === key).length] as const)
    .filter(([, n]) => n > 0);

  return (
    <main style={{ maxWidth: 900, margin: "0 auto", padding: "40px 20px 100px" }}>
      <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
      <h1 style={{ fontSize: 26, margin: "8px 0 2px" }}>Prospects</h1>
      <p style={{ color: "var(--muted)", margin: "0 0 24px", fontSize: 14 }}>
        Businesses that could become Leadgen customers. {all.length} researched, {open.length} not contacted yet. This page never contacts anyone.
      </p>

      <form style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "end", marginBottom: 28 }}>
        <Select name="trade" label="Kind of business" value={trade} all="All kinds" options={TRADE_KEYS.map((k) => [k, TRADES[k].label])} />
        <Select name="city" label="City" value={city} all="All cities" options={cities.map((c) => [c, c])} />
        <Select name="status" label="Status" value={status} all="Next best" options={Object.entries(STATUS)} />
        <button style={{ ...button("var(--accent)"), borderRadius: 8 }}>Show</button>
      </form>

      {status ? (
        <Section title={`${STATUS[status] ?? "Unknown status"} (${listed.length})`}>
          {listed.length === 0 && <div style={card}>None match these filters.</div>}
          {listed.map((p) => <Card key={p.id} p={p} plays={plays} />)}
        </Section>
      ) : (
        <Section title="Next best batch" hint={model.results
          ? "Mostly the strongest matches, plus some the system knows less about, so it keeps learning."
          : "No results yet, so this follows the research scores. Record what happens and the order will start to learn."}>
          {batch.length === 0 && <div style={card}>Nobody left to suggest for these filters.</div>}
          {batch.map((b) => <Card key={b.candidate.id} p={b.candidate} pick={b} model={model} plays={plays} />)}
        </Section>
      )}

      <Section title="What it has learned">
        <div style={card}>
          <strong>{model.ready ? "Learning from real results" : "Still learning"}</strong>
          <p style={note}>
            {model.results} result{model.results === 1 ? "" : "s"} so far: {model.positives} demo{model.positives === 1 ? "" : "s"} or wins, {model.results - model.positives} no.
            {" "}{waiting} waiting for an answer; silence counts as a no after {WAIT_DAYS} days.
            {!model.ready && ` It shows no percentages until there are ${ENOUGH.results} results, with at least ${ENOUGH.each} demos or wins and ${ENOUGH.each} noes.`}
          </p>
          {learned.length > 0 && (
            <ul style={{ listStyle: "none", margin: "12px 0 0", padding: 0 }}>
              {learned.map((l) => (
                <li key={l.label} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "2px 12px", padding: "8px 0", borderTop: "1px solid var(--border)" }}>
                  <span>{l.label}</span>
                  <span style={{ color: l.effect === "helps" ? "var(--accent)" : l.effect === "hurts" ? "var(--warn)" : "var(--muted)" }}>
                    {l.positives} of {l.results} said yes · {l.effect === "helps" ? "better odds" : l.effect === "hurts" ? "worse odds" : "not clear yet"}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p style={{ ...note, marginTop: 14 }}>
            <strong>Approaches.</strong> {plays.ready ? "" : "Still learning. "}{plays.results} result{plays.results === 1 ? "" : "s"} with an approach recorded.
          </p>
          {plays.results > 0 && (
            <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 13, lineHeight: 1.6 }}>
              {PLAYS.map((play) => ({ play, used: plays.examples.filter((e) => e.play!.split("@")[0] === play.id) })).filter((x) => x.used.length > 0)
                .map(({ play, used }) => <li key={play.id}>{play.name}: {used.filter((e) => e.label === 1).length} of {used.length} said yes</li>)}
            </ul>
          )}
          {lost.length > 0 && <p style={note}>Why they said no: {lost.map(([label, n]) => `${label.toLowerCase()} ${n}`).join(", ")}.</p>}
        </div>
      </Section>
    </main>
  );
}

/* ── pieces ─────────────────────────────────────────────────────────────── */

const today = () => Math.floor(Date.now() / 86400_000);
const day = (d: Date) => d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function Card({ p, pick, model, plays }: { p: Prospect; pick?: BatchPick<Prospect>; model?: Model; plays: PlayModel }) {
  const route = contactRoute(p.row);
  const stopped = p.blocked;
  const site = httpUrl(p.row.website);
  const chance = model?.ready ? predict(model, p) : null;
  const signals = playSignals(p);
  const allowed = p.blocked || p.state.status !== "new" ? [] : allowedPlays(p.row, signals);
  // Seeded per business and day, so the suggestion stays put while the list changes around it.
  const best = recommendPlay(p, allowed, signals, plays, seeded(today() ^ parseInt(p.id.slice(0, 8), 16)));
  const signal = p.why[0] && { kind: p.why[0].kind, text: SIGNAL_KINDS[p.why[0].kind].label };
  const used = PLAYS.find((play) => play.id === p.state.play?.split("@")[0]);
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <article style={{ ...card, marginBottom: 12, overflowWrap: "anywhere" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 10px", alignItems: "baseline" }}>
        <h3 style={{ fontSize: 16, margin: 0 }}>{p.name}</h3>
        {pick?.exploring && <span style={{ fontSize: 12, padding: "2px 8px", borderRadius: 20, color: "var(--warn)", border: "1px solid var(--warn)" }}>Exploring</span>}
        {!pick && <span style={{ fontSize: 13, color: "var(--muted)" }}>{STATUS[p.state.status]}{p.state.reason ? `: ${LOST_REASONS[p.state.reason as LostReason]}` : ""}</span>}
      </div>
      <p style={{ ...note, marginTop: 2 }}>
        {[p.row.trade, p.row.city, p.row.country].filter(Boolean).join(" · ")}
        {site && <> · <a href={site} target="_blank" rel="noopener noreferrer nofollow" style={{ color: "var(--accent)" }}>{new URL(site).hostname}</a></>}
      </p>

      {p.why.length > 0 && (
        <ul aria-label="Why now" style={{ listStyle: "none", margin: "10px 0 0", padding: 0, lineHeight: 1.6 }}>
          {p.why.map((s) => {
            const url = httpUrl(s.url);
            return (
              <li key={s.kind}><strong style={{ color: "var(--accent)" }}>Why now:</strong> {SIGNAL_KINDS[s.kind].label}{s.note ? `, ${s.note}` : ""} ({day(s.seenAt)}, counts until {day(s.expiresAt)})
                {url && <> <a href={url} target="_blank" rel="noopener noreferrer nofollow" style={{ color: "var(--accent)" }}>see it</a></>}</li>
            );
          })}
        </ul>
      )}

      {pick && (
        <ul style={{ margin: "10px 0 0", paddingLeft: 18, lineHeight: 1.5 }}>
          {pick.reasons.map((r) => <li key={r}>{r}</li>)}
          {pick.lookalike !== null && <li>Matches your won customers on {pct(pick.lookalike)} of what is known</li>}
          {pick.exploring && <li>Picked to learn: there are few results from businesses like this</li>}
          {pick.unknown.length > 0 && <li style={{ color: "var(--muted)" }}>Not known: {pick.unknown.join(", ")}</li>}
          {chance && <li>Estimated chance of a demo or win: {pct(chance.p)} (likely between {pct(chance.low)} and {pct(chance.high)})</li>}
        </ul>
      )}

      <p style={{ margin: "10px 0 0", color: stopped || !route.channel ? "var(--warn)" : "var(--text)" }}>
        <strong>{stopped ? "Do not contact" : route.channel ? `Lawful route: ${route.channel}` : "Don't contact"}.</strong>{" "}
        {stopped ? "They, or a listing with the same phone or email, asked not to be contacted." : route.rule}
      </p>

      <details style={{ marginTop: 10 }}>
        <summary style={summary}>Evidence and contact details</summary>
        <p style={note}>{p.row.evidence || "No evidence recorded."}</p>
        {p.row.evidenceUrls.map(httpUrl).filter((u) => u !== null).map((u) => (
          <div key={u}><a href={u} target="_blank" rel="noopener noreferrer nofollow" style={{ color: "var(--accent)", fontSize: 13 }}>{u}</a></div>
        ))}
        {!stopped && <p style={note}>Phone: {p.row.phone ?? "not known"} · Email: {p.row.publicEmail ?? "not known"}</p>}
        <p style={note}>Recorded lawful basis: {p.row.lawfulBasis ?? "none"}</p>
        {p.row.nextAction && <p style={note}>Next: {p.row.nextAction}</p>}
      </details>

      {!stopped && (
        <form action={saveOutcome} style={{ marginTop: 12 }}>
          <input type="hidden" name="id" value={p.id} />
          {best && (
            <PlayPanel suggested={best.play.id} reason={best.reason} options={allowed.map((play) => ({
              id: play.id, name: play.name, steps: play.steps, source: play.source, lawful: play.lawful[p.row.country as "US" | "CA" | "GB"] ?? "",
              // A partner play is written to an agency, not to this business.
              draft: play.draft({ business: play.channel === "partner" ? "[AGENCY NAME]" : p.name, city: p.row.city ?? undefined, signal }),
            }))} />
          )}
          {!best && p.state.status === "new" && <p style={{ ...note, margin: "0 0 10px" }}>No approach fits what is recorded for this business yet.</p>}
          {used && <p style={{ ...note, margin: "0 0 10px" }}>Approach used: {used.name}</p>}
          <div style={row}>
            {(["contacted", "replied", "demo", "won"] as const).filter((k) => k !== p.state.status).map((k) => (
              <button key={k} name="kind" value={k} style={button(k === "won" || k === "demo" ? "var(--accent)" : "var(--text)")}>{STATUS[k]}</button>
            ))}
            {p.state.status !== "new" && <button name="kind" value="undo" style={button("var(--muted)")}>Undo last</button>}
          </div>
          <details style={{ marginTop: 8 }}>
            <summary style={summary}>They said no</summary>
            <div style={{ ...row, marginTop: 8 }}>
              {Object.entries(LOST_REASONS).map(([key, label]) => <button key={key} name="reason" value={key} style={button("var(--muted)")}>{label}</button>)}
            </div>
          </details>
          <details style={{ marginTop: 4 }}>
            <summary style={summary}>Stop contacting them</summary>
            <p style={note}>This can&apos;t be undone. They won&apos;t be suggested again, and the system won&apos;t learn from them.</p>
            <button name="kind" value="do_not_contact" style={button("var(--danger)")}>Never contact again</button>
          </details>
        </form>
      )}
      {!stopped && p.state.status === "new" && (
        <details style={{ marginTop: 4 }}>
          <summary style={summary}>Add a reason to contact them now</summary>
          <SignalForm id={p.id} kinds={SIGNAL_KIND_KEYS.map((k) => [k, SIGNAL_KINDS[k].label])} />
        </details>
      )}
    </article>
  );
}

const card: React.CSSProperties = {
  padding: "16px 18px", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius)", fontSize: 14,
};
const note: React.CSSProperties = { color: "var(--muted)", fontSize: 13, margin: "8px 0 0" };
const row: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8 };
const summary: React.CSSProperties = { cursor: "pointer", color: "var(--muted)", fontSize: 13, padding: "8px 0" };
/** 40px tall, so it can be hit with a thumb. */
const button = (colour: string): React.CSSProperties => ({
  fontSize: 13, minHeight: 40, padding: "0 14px", borderRadius: 20, background: "transparent", color: colour, border: `1px solid ${colour}`,
});

function Select({ name, label, value, all, options }: { name: string; label: string; value: string; all: string; options: (readonly [string, string])[] }) {
  return (
    <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--muted)", flex: "1 1 150px" }}>
      {label}
      <select name={name} defaultValue={value} style={{ minHeight: 40, padding: "0 10px", fontSize: 16, color: "var(--text)", background: "var(--panel-2)", border: "1px solid var(--border)", borderRadius: 8 }}>
        <option value="">{all}</option>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 32 }}>
      <h2 style={{ fontSize: 15, textTransform: "uppercase", letterSpacing: 0.6, color: "var(--muted)", margin: "0 0 10px" }}>{title}</h2>
      {hint && <p style={{ ...note, margin: "0 0 12px" }}>{hint}</p>}
      {children}
    </section>
  );
}
