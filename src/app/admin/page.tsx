import type { Metadata } from "next";
import Link from "next/link";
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
          <ul className={s.health}>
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
      <section aria-labelledby="attention" className={troubled.length ? s.alarm : s.calm}>
        <h2 id="attention">{troubled.length ? "Needs you now" : real.length ? "Nothing needs you" : "No businesses yet"}</h2>
        {!real.length && <p>When the first one is set up, anything wrong with it shows here. <Link href="/setup">Set up a business</Link></p>}
        {troubled.length > 0 && (
          <ul>
            {troubled.map((b) => b.problems.map((p) => (
              <li key={`${b.slug} ${p.what}`}>
                <span><strong>{b.name}</strong> {p.what}</span>
                <Open slug={b.slug} name={b.name} places={[p.open]} />
              </li>
            )))}
          </ul>
        )}
      </section>

      <section aria-labelledby="businesses">
        <h2 id="businesses">Every business</h2>
        <dl className={s.totals}>
          {(["calls", "chats", "leads", "bookings"] as const).map((k) => (
            <div key={k}><dt>{k}</dt><dd>{totals[k][0]}<small>{totals[k][1]} in 30 days</small></dd></div>
          ))}
        </dl>
        <p className={s.note}>Large numbers are the last 7 days, for real businesses only.</p>
        {real.length ? <Businesses rows={real} now={now} /> : <p className={s.empty}>No real business has been set up yet.</p>}
        {pretend.length > 0 && (
          <details className={s.pretend}>
            <summary>{pretend.length} demo and test {pretend.length === 1 ? "business" : "businesses"}, not counted above</summary>
            <Businesses rows={pretend} now={now} />
          </details>
        )}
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

const STATUS = { Live: s.live, Quiet: s.quiet, "Setting up": s.setup };

/** The roles are spelled out because on a phone the cells are laid out as blocks, which drops a table's own. */
function Businesses({ rows, now }: { rows: BusinessRow[]; now: Date }) {
  const pair = ([week, month]: [number, number]) => <>{week}<small> / {month}</small></>;
  return (
    <table role="table" className={s.table}>
      <caption>Counts are the last 7 days / 30 days</caption>
      <thead role="rowgroup"><tr role="row">
        {["Business", "Status", "Calls", "Chats", "Leads", "Bookings", "Last activity", "Open"].map((h) => <th key={h} role="columnheader" scope="col">{h}</th>)}
      </tr></thead>
      <tbody role="rowgroup">
        {rows.map((b) => (
          <tr key={b.slug} role="row">
            <th role="rowheader" scope="row">{b.name}<small>{[b.pretend, b.kind, b.country].filter(Boolean).join(", ")}</small></th>
            <td role="cell" data-label="Status"><span className={`${s.status} ${STATUS[b.status]}`}>{b.status}</span></td>
            <td role="cell" data-label="Calls">{pair(b.calls)}</td>
            <td role="cell" data-label="Chats">{pair(b.chats)}</td>
            <td role="cell" data-label="Leads">{pair(b.leads)}</td>
            <td role="cell" data-label="Bookings">{pair(b.bookings)}</td>
            <td role="cell" data-label="Last activity">{b.lastActivity ? <Ago at={b.lastActivity} now={now} /> : "None yet"}</td>
            <td role="cell" className={s.open}><Open slug={b.slug} name={b.name} places={["dashboard", "inbox", "settings"]} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Open({ slug, name, places }: { slug: string; name: string; places: ("dashboard" | "inbox" | "settings")[] }) {
  return (
    <form action={openBusiness}>
      <input type="hidden" name="business" value={slug} />
      {places.map((p) => <button key={p} name="to" value={p} aria-label={`Open the ${p} of ${name}`}>{p}</button>)}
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

/** Red is for something that has stopped. Something never set up is only noted. */
function Health({ name, ready, good, bad, without, fault }: { name: string; ready: boolean; good: string; bad: string; without?: string; fault?: boolean }) {
  return <li><span className={ready ? s.yes : fault ? s.no : s.unset}>{ready ? good : bad}</span><strong>{name}</strong>{!ready && without && <p>{without}</p>}</li>;
}
