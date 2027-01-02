"use client";

import Link from "next/link";
import { startTransition, useActionState, useState } from "react";
import { saveQuote, type QuoteState } from "./actions";

// 16px, or an iPhone zooms the page when a field is tapped.
const input: React.CSSProperties = {
  width: "100%", minHeight: 44, padding: "8px 10px", fontSize: 16, fontFamily: "inherit", borderRadius: 8,
  border: "1px solid var(--border)", background: "var(--panel-2)", color: "var(--text)", colorScheme: "dark",
};
const label: React.CSSProperties = { fontSize: 12, color: "var(--muted)", display: "block", minWidth: 0 };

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
      {editing ? <><input type="hidden" name="edit" value="1" /><div style={label}>Customer<div style={{ fontSize: 16, color: "var(--text)", paddingTop: 10 }}>{editing.customer}</div></div></> : (
        <label style={label}>Customer
          <select name="customer" required defaultValue="" style={input}>
            <option value="" disabled>Choose…</option>
            {customers.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
      )}
      <label style={label}>What it&apos;s for<input name="service" required maxLength={100} defaultValue={editing?.service} style={input} /></label>
      <label style={label}>Amount ({currency})<input name="amount" required inputMode="decimal" defaultValue={editing?.amount} placeholder="1,250.00" style={input} /></label>
      <label style={label}>When you sent it<input name="sentAt" type="datetime-local" required defaultValue={editing?.sentAt ?? now} style={input} /></label>
      <label style={label}>Valid until (optional)<input name="validUntil" type="date" defaultValue={editing?.validUntil} style={input} /></label>
      <label style={label}>Note to yourself (optional)<input name="note" maxLength={1000} defaultValue={editing?.note} style={input} /></label>
      <div style={{ gridColumn: "1 / -1", display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
        <button disabled={pending} style={{ minHeight: 44, padding: "8px 16px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: "1px solid var(--accent)", background: "var(--accent-dim)", color: "var(--accent)", opacity: pending ? 0.5 : 1 }}>
          {pending ? "Saving…" : editing ? "Save changes" : "Add quote"}
        </button>
        {editing && <Link href="/dashboard#quotes" style={{ color: "var(--muted)", fontSize: 14 }}>Cancel</Link>}
        <span role="status" style={{ fontSize: 13, color: state?.error ? "var(--danger)" : "var(--accent)" }}>{state?.error ?? state?.saved}</span>
      </div>
    </form>
  );
  if (editing) return form;
  if (!customers.length) return <p style={{ color: "var(--muted)", fontSize: 13 }}>Once someone has been in touch, you can record a quote for them here.</p>;
  return (
    <details style={{ marginTop: 12 }}>
      <summary style={{ cursor: "pointer", color: "var(--accent)", fontSize: 14, padding: "10px 0" }}>Add a quote you&apos;ve sent</summary>
      {form}
    </details>
  );
}
