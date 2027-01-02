import s from "./app.module.css";

export function Section({ id, title, hint, rest, children }: { id?: string; title: string; hint?: string; rest?: boolean; children: React.ReactNode }) {
  return <section id={id} className={rest ? `${s.section} ${s.rest}` : s.section}><h2>{title}</h2>{hint && <p className={s.hint}>{hint}</p>}{children}</section>;
}

/** Something worth knowing but not today's business: closed until asked for. */
export function Fold({ title, note, hint, children }: { title: string; note?: string; hint?: string; children: React.ReactNode }) {
  return (
    <details className={s.fold}>
      <summary><h3>{title}</h3>{note && <span>{note}</span>}</summary>
      <div>{hint && <p>{hint}</p>}{children}</div>
    </details>
  );
}

/** One line of the ledger for each figure. None is shown without saying what it is. */
export function Ledger({ of }: { of: { label: string; value: string | number; means?: string }[] }) {
  return (
    <dl className={s.ledger}>
      {of.map((f) => (
        <div key={f.label} className={`${s.entry} card`}>
          <dd className={/\d/.test(String(f.value)) ? s.number : `${s.number} ${s.words}`}>{f.value}</dd>
          <dt>{f.label}</dt>{f.means && <dd className={s.means}>{f.means}</dd>}
        </div>
      ))}
    </dl>
  );
}
