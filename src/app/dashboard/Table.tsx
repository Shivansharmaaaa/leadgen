import Link from "next/link";
import s from "./table.module.css";

/**
 * A table that becomes one card per row on a phone, so nothing, least of all
 * a button, is off the side of the screen. The roles are spelled out because
 * browsers stop treating a table as one once its display changes.
 */
export function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className={s.box}>
      <table role="table" className={s.table}>
        <thead role="rowgroup">
          <tr role="row">
            {head.map((h) => <th key={h} role="columnheader" scope="col">{h}</th>)}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row, i) => (
            <tr key={i} role="row">
              {row.map((cell, j) => <td key={j} role="cell" data-label={head[j] || undefined}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The buttons that end a row: small beside a mouse, a thumb's size on a phone or touch screen. */
export function RowButton({ colour, label, children, ...rest }: {
  name: string; value: string; colour: string; label: string; children: string;
}) {
  return <button {...rest} aria-label={`${children}: ${label}`} className={s.button} style={{ color: colour }}>{children}</button>;
}

/** A link that sits beside those buttons and is the same size. */
export function RowLink({ href, label, children }: { href: string; label: string; children: string }) {
  return <Link href={href} aria-label={`${children}: ${label}`} className={`${s.button} ${s.link}`}>{children}</Link>;
}

export const rowButtons = s.buttons;
