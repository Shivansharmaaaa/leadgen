"use client";

import Link from "next/link";
import { startTransition, useActionState, useState } from "react";
import { saveQuote, type QuoteState } from "./actions";
import s from "../_app/app.module.css";


type Fields = { service: string; amount: string; sentAt: string; validUntil: string; note: string };

/** Records a quote the owner has sent, or changes one that is still open. */
export function QuoteForm({ id, currency, now, customers, editing }: {
  id: string; currency: string; now: string; customers: { value: string; label: string }[];
  editing?: Fields & { customer: string };
}) {
  // The first id is kept while the page refreshes around a half-filled form.
  const [firstId] = useState(id);
  const [state, action, pending] = useActionState<QuoteState, FormData>(saveQuote, undefined);
  const current = state?.id ?? firstId;
  const form = (
    <form
      key={current} action={action}
      // Sent by hand so React doesn't empty the form when there is a mistake to fix.
      onSubmit={(e) => { e.preventDefault(); const data = new FormData(e.currentTarget); if (!pending) startTransition(() => action(data)); }}
      style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12, marginTop: 12 }}
    >
      <input type="hidden" name="id" value={current} />
      {editing ? <><input type="hidden" name="edit" value="1" /><div className={s.field}>Customer<div style={{ fontWeight: 400, paddingTop: 10 }}>{editing.customer}</div></div></> : (
        <label className={s.field}>Customer
          <select name="customer" required defaultValue="">
            <option value="" disabled>Choose…</option>
            {customers.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
      )}
      <label className={s.field}>What it&apos;s for<input name="service" required maxLength={100} defaultValue={editing?.service} /></label>
      <label className={s.field}>Amount ({currency})<input name="amount" required inputMode="decimal" defaultValue={editing?.amount} placeholder="1,250.00" /></label>
      <label className={s.field}>When you sent it<input name="sentAt" type="datetime-local" required defaultValue={editing?.sentAt ?? now} /></label>
      <label className={s.field}>Valid until (optional)<input name="validUntil" type="date" defaultValue={editing?.validUntil} /></label>
      <label className={s.field}>Note to yourself (optional)<input name="note" maxLength={1000} defaultValue={editing?.note} /></label>
      <div style={{ gridColumn: "1 / -1", display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
        <button disabled={pending} className={s.button}>
          {pending ? "Saving…" : editing ? "Save changes" : "Add quote"}
        </button>
        {editing && <Link href="/dashboard#quotes" className={s.quiet}>Cancel</Link>}
        <span role="status" style={{ fontSize: 15, color: state?.error ? "var(--danger)" : "var(--accent)" }}>{state?.error ?? state?.saved}</span>
      </div>
    </form>
  );
  if (editing) return form;
  if (!customers.length) return <p className={s.hint}>Once someone has been in touch, you can record a quote for them here.</p>;
  return (
    <details className={s.fold} style={{ marginTop: 16 }}>
      <summary><h3>Add a quote you&apos;ve sent</h3></summary>
      <div>{form}</div>
    </details>
  );
}
