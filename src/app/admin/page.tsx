import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { operatorPage } from "@/server/auth/owner";
import { listDemoRequests, type StoredDemoRequest } from "@/server/features/demo-request";
import { adminOverview, services, type BusinessRow } from "@/server/queries/admin";
import { openBusiness } from "./actions";
import { AdminNav } from "./AdminNav";
import s from "./admin.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "All businesses | Leadgen", robots: { index: false } };

const REQUESTS = 50;

export default async function AdminPage() {
  await operatorPage("/admin");
  // The health list is most needed when the database is down.
  const data = await Promise.all([adminOverview(), listDemoRequests(REQUESTS)]).catch((e: unknown) => {
    console.error("admin overview failed", (e as { code?: string }).code ?? (e as Error).name);
    return null;
  });
  const now = new Date();

  return (
    <div className={s.page}>
      <AdminNav current="/admin" />
      <main className={s.overview}>
        <h1>All businesses</h1>
        {data ? <Overview data={data[0]} requests={data[1]} now={now} /> : (
          <p role="alert" className={s.down}>The database isn&apos;t answering, so there are no numbers to show. Nothing below has been lost.</p>
        )}
        <section aria-labelledby="health">
          <h2 id="health">Is it all running?</h2>
          <ul className={s.keys}>
            <Health name="Database" ready={Boolean(data)} good="Answering" bad="Not answering" fault />
            {data && <Health name="Background worker" ready={!data[0].overdue} good="Keeping up" bad={`${data[0].overdue} overdue`}
              without="Reminders, alerts and follow-ups aren't going out. Is npm run worker running?" fault />}
            {services().map((x) => <Health key={x.name} name={x.name} ready={x.ready} good="Set up" bad="Not set up" without={x.without} />)}
          </ul>
        </section>
      </main>
    </div>
  );
}

type Data = Awaited<ReturnType<typeof adminOverview>>;

function Overview({ data, requests, now }: { data: Data; requests: StoredDemoRequest[]; now: Date }) {
  const { real, pretend, totals } = data;
  const troubled = real.filter((b) => b.problems.length);
  return (
    <>
      <section aria-labelledby="board">
        {troubled.length > 0
          ? <h2 id="board">{troubled.length} {troubled.length === 1 ? "business needs" : "businesses need"} you</h2>
          : <div className={s.calm}>
              <h2 id="board">{real.length ? "Nothing needs you" : "No businesses yet"}</h2>
              {!real.length && <p>When the first one is set up, it gets a line here. <Link href="/setup">Set up a business</Link></p>}
            </div>}
        {real.length > 0 && <Board rows={real} now={now} />}
        {pretend.length > 0 && (
          <details className={s.pretend}>
            <summary>{pretend.length} demo and test {pretend.length === 1 ? "business" : "businesses"}, not counted below</summary>
            <Board rows={pretend} now={now} />
          </details>
        )}
      </section>

      <section aria-labelledby="totals">
        <h2 id="totals">All together, the last 7 days</h2>
        <dl className={s.totals}>
          {(["calls", "chats", "leads", "bookings"] as const).map((k) => (
            <div key={k}><dt>{k}</dt><dd>{totals[k][0]}<small>{totals[k][1]} in 30 days</small></dd></div>
          ))}
        </dl>
        <p className={s.note}>Real businesses only.</p>
      </section>

      <section aria-labelledby="requests">
        <h2 id="requests">Asked for a demo</h2>
        {!requests.length && <p className={s.empty}>Nobody has used the form on the front page yet.</p>}
        {requests.length === REQUESTS && <p className={s.note}>The latest {REQUESTS}.</p>}
        <ul className={s.requests}>
          {requests.map((r) => (
            <li key={r.id}>
              <h3>{r.business}</h3>
              <Ago at={r.at} now={now} />
              <dl>
                <Field name="Name" value={r.name} /><Field name="Kind" value={r.trade} /><Field name="City" value={r.city} />
                <Field name="Email" value={r.email} /><Field name="Phone" value={r.phone} /><Field name="Message" value={r.message} wide />
              </dl>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="sales">
        <h2 id="sales">Find the next one</h2>
        <ul className={s.sales}>
          <li><Link href="/prospects">Businesses to pitch</Link><span>Who to approach next, and why.</span></li>
          <li><Link href="/demos">Demos</Link><span>A private page where one business can try it.</span></li>
          <li><Link href="/setup">Set up a business</Link><span>A few minutes, then it can answer.</span></li>
        </ul>
      </section>
    </>
  );
}

/**
 * The switchboard: one line for each business, and a lamp that always has its
 * word beside it. The roles are spelled out because on a phone the cells are
 * laid out as blocks, which drops a table's own.
 */
function Board({ rows, now }: { rows: BusinessRow[]; now: Date }) {
  const pair = ([week, month]: [number, number]) => <>{week}<small> / {month}</small></>;
  return (
    <table role="table" className={s.table}>
      <caption>Counts are the last 7 days / 30 days</caption>
      <thead role="rowgroup"><tr role="row">
        {["Status", "Business", "Calls", "Chats", "Leads", "Bookings", "Last activity", "Open"].map((h) => <th key={h} role="columnheader" scope="col">{h}</th>)}
      </tr></thead>
      <tbody role="rowgroup">
        {rows.map((b) => {
          // A made-up business has nobody to let down.
          const problems = b.pretend ? [] : b.problems, needs = problems.length > 0;
          return (
            <Fragment key={b.slug}>
              <tr role="row" className={needs ? s.needs : undefined}>
                <td role="cell" data-label="Status">
                  <span className={s.status}><i className={needs ? s.red : b.status === "Live" ? s.lit : s.ring} />{needs ? "Needs you" : b.status}</span>
                </td>
                <th role="rowheader" scope="row">{b.name}<small>{[b.pretend, b.kind, b.country].filter(Boolean).join(", ")}</small></th>
                <td role="cell" data-label="Calls">{pair(b.calls)}</td>
                <td role="cell" data-label="Chats">{pair(b.chats)}</td>
                <td role="cell" data-label="Leads">{pair(b.leads)}</td>
                <td role="cell" data-label="Bookings">{pair(b.bookings)}</td>
                <td role="cell" data-label="Last activity">{b.lastActivity ? <Ago at={b.lastActivity} now={now} /> : "None yet"}</td>
                <td role="cell" className={s.open}><Open slug={b.slug} name={b.name} fix={problems.map((p) => p.open)} /></td>
              </tr>
              {needs && (
                <tr role="row" className={s.why}>
                  <td role="cell" colSpan={8}>
                    <ul aria-label={`Why ${b.name} needs you`}>
                      {problems.map((p) => <li key={p.what}>It {p.what}</li>)}
                    </ul>
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

/** The pages where something needs doing are filled in. */
function Open({ slug, name, fix }: { slug: string; name: string; fix: string[] }) {
  return (
    <form action={openBusiness}>
      <input type="hidden" name="business" value={slug} />
      {["dashboard", "inbox", "settings"].map((p) => (
        <button key={p} name="to" value={p} className={fix.includes(p) ? s.fix : undefined} aria-label={`Open the ${p} of ${name}${fix.includes(p) ? ", something there needs you" : ""}`}>{p}</button>
      ))}
    </form>
  );
}

const Field = ({ name, value, wide }: { name: string; value?: string; wide?: boolean }) =>
  value ? <div className={wide ? s.wide : undefined}><dt>{name}</dt><dd>{value}</dd></div> : null;

function Ago({ at, now }: { at: Date; now: Date }) {
  const mins = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));
  const text = mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
  return <time dateTime={at.toISOString()} title={at.toUTCString()}>{text}</time>;
}

/** One key on the panel: lit, failing, or never set up. Red is only for something that has stopped. */
function Health({ name, ready, good, bad, without, fault }: { name: string; ready: boolean; good: string; bad: string; without?: string; fault?: boolean }) {
  return <li className={ready ? s.on : fault ? s.bad : s.off}><strong>{name}</strong><b>{ready ? good : bad}</b>{!ready && without && <p>{without}</p>}</li>;
}
