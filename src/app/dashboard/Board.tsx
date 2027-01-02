"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import s from "./board.module.css";

export type Departure = { id: string; time: string; who: string; what: string; status: string; tone?: "ask" | "done" };

/** A status that changed since it was last drawn flips over once. Coming back to the page brings it up to date. */
export function Board({ title, rows, empty }: { title: string; rows: Departure[]; empty: string }) {
  const router = useRouter();
  const before = useRef(new Map<string, string>());
  const changed = rows.filter((r) => before.current.has(r.id) && before.current.get(r.id) !== r.status).map((r) => r.id);
  useEffect(() => { before.current = new Map(rows.map((r) => [r.id, r.status])); });
  useEffect(() => {
    const look = () => { if (!document.hidden) router.refresh(); };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [router]);
  return (
    <section id="today" className={s.board}>
      <h2>{title}</h2>
      {rows.length === 0 ? <p>{empty}</p> : (
        // Roles spelled out: browsers stop treating a table as one once its display changes.
        <table role="table">
          <thead role="rowgroup"><tr role="row">{["Time", "Who", "For", "Status"].map((h) => <th key={h} role="columnheader" scope="col">{h}</th>)}</tr></thead>
          <tbody role="rowgroup">
            {rows.map((r) => (
              <tr key={r.id} role="row">
                <td role="cell" className={s.time}>{r.time}</td><td role="cell" className={/^\+/.test(r.who) ? s.digits : undefined}>{r.who}</td><td role="cell">{r.what}</td>
                <td role="cell" key={r.status} className={[r.tone && s[r.tone], changed.includes(r.id) && s.flip].filter(Boolean).join(" ") || undefined}>{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
