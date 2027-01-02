import type { Metadata } from "next";
import { AdminNav } from "@/app/admin/AdminNav";
import a from "@/app/admin/admin.module.css";
import { pageOperator } from "@/server/auth/owner";
import type { Brief } from "@/server/marketing/brief";
import { loadDesk, type Mail } from "@/server/marketing/desk";
import { PARTS, WINDOW_DAYS, type Part } from "@/server/marketing/experiments";
import { LOST_REASONS } from "@/server/marketing/learn";
import { PLAYS } from "@/server/marketing/plays";
import { REASONS, type Reason } from "@/server/marketing/replies";
import { addWording, decideWording, endDemo, pasteReply, saveAnswer, sortReply } from "./actions";
import { Form } from "./Form";
import s from "./outreach.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Outreach | Leadgen", robots: { index: false } };

const CHOICES = (Object.keys(REASONS) as Reason[]).filter((r) => r !== "other");
const EMAILS = PLAYS.filter((p) => p.channel === "email");
const approach = (id: string) => PLAYS.find((p) => p.id === id)?.name ?? id;
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const businesses = (n: number) => `${n} ${n === 1 ? "business" : "businesses"}`;

export default async function OutreachPage() {
  await pageOperator("/admin/outreach");
  const d = await loadDesk();
  const drafts = d.wordings.filter((w) => w.status === "draft"), live = d.wordings.filter((w) => w.status === "live");
  return (
    <div className={a.page}><AdminNav current="/admin/outreach" /><main className={a.narrow}>
      <h1>Outreach</h1>
      <p className={s.hint}>What businesses wrote back, and what it teaches. This page never contacts anyone.</p>

      <Section id="paste" title="Add a reply" hint="Paste the whole email. The part they quoted is left out.">
        <Form action={pasteReply} label="Add a reply">
          <div className={s.fields}>
            <label>Who it is from
              <select name="business" required defaultValue=""><option value="" disabled>Choose a business</option>{d.businesses.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>
            <label>Subject (optional)<input name="subject" maxLength={300} /></label>
            <label className={s.wide}>What they wrote<textarea name="text" required maxLength={20000} /></label>
            <button>Save reply</button>
          </div>
        </Form>
      </Section>

      <Section id="read" title={`Read these yourself (${d.toRead.length})`} hint="It isn't clear what they mean. Nobody here is suggested for another email until you say.">
        <Mails mails={d.toRead} none="Nothing unclear.">{(m) => (
          <Form action={sortReply} label={`What ${m.name} means`}>
            <input type="hidden" name="id" value={m.id} />
            <div className={s.fields}>
              <label>What they mean
                <select name="reason" required defaultValue={m.reason === "other" ? "" : m.reason}><option value="" disabled>Choose</option>{CHOICES.map((r) => <option key={r} value={r}>{REASONS[r]}</option>)}</select></label>
              <label>Write again on (optional)<input name="day" type="date" /></label>
              <button>Save</button>
            </div>
          </Form>
        )}</Mails>
      </Section>

      <Section id="answer" title={`Waiting for your answer (${d.toAnswer.length})`} hint="Answer from your own mailbox, then paste what you wrote. Answers that lead to a demo are shown again under the reasons below.">
        <Mails mails={d.toAnswer} none="Nobody is waiting.">{(m) => <>
          <BriefNotes brief={d.briefs.get(m.prospectId)!} />
          <Form action={saveAnswer} label={`Your answer to ${m.name}`}>
            <input type="hidden" name="id" value={m.id} />
            <div className={s.fields}><label className={s.wide}>What you wrote back<textarea name="answer" required maxLength={4000} /></label><label className={s.tick}><input type="checkbox" name="demo" /> They agreed to a demo</label><button>Mark as answered</button></div>
          </Form>
        </>}</Mails>
      </Section>

      <Section id="demos" title={`Demos (${d.demos.length})`} hint="Read the brief before you start. Afterwards, say how it went: a no after a demo teaches the most.">
        {d.demos.length === 0 ? <p className={s.empty}>None agreed yet.</p> : (
          <ul className={s.list}>
            {d.demos.map((b) => (
              <li key={b.id}>
                <h3>{b.name}</h3>
                <p className={s.small}>{b.about}{b.phone && ` · ${b.phone}`}</p>
                <BriefNotes brief={b} />
                <Form action={endDemo} label={`How the demo with ${b.name} went`}>
                  <input type="hidden" name="id" value={b.id} />
                  <div className={s.fields}>
                    <label>How it went
                      <select name="went" required defaultValue=""><option value="" disabled>Choose</option><option value="won">They became a customer</option>
                        <optgroup label="They said no">{Object.entries(LOST_REASONS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</optgroup></select></label>
                    <button>Save</button>
                  </div>
                </Form>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="due" title={`Time to write again (${d.due.length})`} hint="They named a day, and it has come. Write once.">
        <Mails mails={d.due} none="Nobody today." />
      </Section>

      <Section id="why" title="Why they say no" hint="Each business counts once per reason. Unclear replies are left out until you have read them.">
        {d.week.tryNext && <p className={s.says}>Try next, for {d.week.tryNext.trade}: {d.week.tryNext.idea} ({d.week.tryNext.count} of {d.week.tryNext.of} gave this reason.)</p>}
        <p className={s.small}>In the last 7 days: {businesses(d.week.replies)} replied, {d.week.interested} interested{d.week.guesses > 0 && `, ${d.week.guesses} still to read`}.</p>
        {d.noes.length === 0 ? <p className={s.empty}>No reasons yet.</p> : (
          <ul className={s.reasons}>
            {d.noes.map((o) => (
              <li key={o.reason}>
                <b>{o.count}</b><strong>{o.label}</strong>
                <span>{o.trades.map((t) => `${t.trade} ${t.count}`).join(", ")}{o.named.length > 0 && `. They use: ${o.named.map((n) => n.name).join(", ")}`}</span>
                <span>{o.turned > 0 && `${businesses(o.turned)} agreed to a demo later.`}</span>
                {o.answers.length > 0 && <details className={s.more}><summary>What you wrote to them</summary>{o.answers.map((x) => <p key={x} className={s.said}>{x}</p>)}</details>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="wording" title="Wordings" hint={`Versions of one part of an email, compared by how many demos they bring. Each business gets ${WINDOW_DAYS} days to answer before it counts.`}>
        {d.tests.map((t) => (
          <div key={`${t.play} ${t.part}`}>
            <h3>{approach(t.play)}: {PARTS[t.part].toLowerCase()}</h3>
            <p className={s.says}>{t.says}</p>
            <ul className={s.reasons}>
              {t.arms.map((x) => (
                <li key={x.id ?? "original"}><b>{x.yes}</b><strong>{x.text}</strong>
                  <span>agreed to a demo, of {x.n} finished. {x.waiting} not finished.{!x.live && " No longer used."}</span>
                  <span>{x.trades.map((y) => `${y.trade} ${y.yes} of ${y.n}`).join(", ")}</span></li>
              ))}
            </ul>
          </div>
        ))}
        <h3>To approve ({drafts.length})</h3>
        {drafts.length === 0 && <p className={s.empty}>None waiting.</p>}
        <Wordings list={drafts} />
        {live.length > 0 && <><h3>In use</h3><Wordings list={live} /></>}
        <h3>Write one</h3>
        <Form action={addWording} label="Write a wording">
          <div className={s.fields}>
            <label>Approach<select name="approach">{EMAILS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label>Part<select name="part">{Object.entries(PARTS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
            <label className={s.wide}>New wording. Write {"{business}"} where the name goes.<textarea name="text" required maxLength={600} /></label>
            <button>Add wording</button>
          </div>
        </Form>
      </Section>

      <Section id="lift" title="Does outreach work?" hint="One business in ten is left alone, chosen by chance. If just as many of those ask for a demo, the emails aren't what brings them.">
        {d.lift.outreach.n + d.lift.holdout.n + d.lift.waiting === 0 ? <p className={s.empty}>No businesses are in the comparison yet.</p> : <>
          <p className={s.says}>{d.lift.outreach.n + d.lift.holdout.n ? d.lift.says : `Too early to say. Nobody's ${WINDOW_DAYS} days are over yet.`}</p>
          <p className={s.small}>{d.lift.waiting} not finished. {d.lift.notWritten} never written to.</p>
          {d.lift.broken > 0 && <p className={s.wrong}>{businesses(d.lift.broken)} should have been left alone and got an email anyway. That makes the comparison less certain.</p>}
        </>}
      </Section>
    </main></div>
  );
}

function Section({ id, title, hint, children }: { id: string; title: string; hint: string; children: React.ReactNode }) {
  return <section className={s.section} aria-labelledby={id}><h2 id={id}>{title}</h2><p className={s.hint}>{hint}</p>{children}</section>;
}

function Mails({ mails, none, children }: { mails: Mail[]; none: string; children?: (m: Mail) => React.ReactNode }) {
  if (!mails.length) return <p className={s.empty}>{none}</p>;
  return (
    <ul className={s.list}>
      {mails.map((m) => (
        <li key={m.id}>
          <h3>{m.name}</h3>
          <time dateTime={m.at.toISOString()}>{day(m.at)}</time>
          <p className={`${s.said} ${m.stop ? s.stop : ""}`}>{m.text}</p>
          {m.stop && <p className={s.small}>Already stopped: they won&apos;t be suggested again. Say why, so it can be counted.</p>}
          {m.followUpAt && <p className={s.small}>They named {day(m.followUpAt)}.</p>}
          {children?.(m)}
        </li>
      ))}
    </ul>
  );
}

/** To read before a call. Closed, so the list stays short. */
function BriefNotes({ brief: b }: { brief: Brief }) {
  return (
    <details className={s.more}>
      <summary>Read the brief</summary>
      <div className={s.brief}>
        {b.said.length > 0 && <><h4>What they wrote</h4>{b.said.map((t, i) => <p key={i} className={s.said}>{t}</p>)}</>}
        {b.known.length > 0 && <><h4>What we know</h4><ul>{b.known.map((k) => <li key={k.text}>{k.text}{k.url && <> <a href={k.url} target="_blank" rel="noopener noreferrer nofollow">see it</a></>}</li>)}</ul></>}
        <h4>Ask</h4><ul>{b.ask.map((q) => <li key={q}>{q}</li>)}</ul>
        <h4>Be ready for</h4>
        <ul>{b.likely.map((l) => (
          <li key={l.label}><strong>{l.label}.</strong> {l.answer}{" "}
            <span className={s.quote}>{l.theirs ? "They said this themselves." : l.count > 0 ? `Heard from ${businesses(l.count)} like theirs.` : "Not heard from businesses like theirs yet."}</span>
            {l.worked.map((w) => <span key={w} className={s.quote}> You once answered: &ldquo;{w}&rdquo; and got a demo.</span>)}</li>
        ))}</ul>
        <h4>Careful</h4><ul>{b.careful.map((c) => <li key={c}>{c}</li>)}</ul>
      </div>
    </details>
  );
}

function Wordings({ list }: { list: Awaited<ReturnType<typeof loadDesk>>["wordings"] }) {
  return (
    <ul className={s.list}>
      {list.map((w) => (
        <li key={w.id}>
          <p className={s.said}>{w.text}</p>
          <p className={s.small}>{approach(w.play)}, {PARTS[w.part as Part].toLowerCase()}.{w.by === "model" && " Suggested by the AI."}{w.answers && ` Answers "${REASONS[w.answers as Reason]}"${w.trade ? `, ${w.trade}` : ""}.`}</p>
          <Form action={decideWording} label={`Decide on: ${w.text.slice(0, 60)}`}>
            <input type="hidden" name="id" value={w.id} />
            <div className={s.fields}>
              {w.status === "draft" && <button name="decision" value="approve">Approve</button>}
              <button name="decision" value="retire" className={s.quiet}>{w.status === "draft" ? "Turn down" : "Stop using"}</button>
            </div>
          </Form>
        </li>
      ))}
    </ul>
  );
}
