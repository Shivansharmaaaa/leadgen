"use client";

import { useActionState } from "react";
import { saveSignal } from "./actions";

export function SignalForm({ id, kinds }: { id: string; kinds: [string, string][] }) {
  const [state, action, pending] = useActionState(saveSignal, undefined);
  return (
    <form action={action} style={{ display: "grid", gap: 8, marginTop: 8 }}>
      <input type="hidden" name="id" value={id} />
      <label style={label}>What you saw
        <select name="signal" style={field}>{kinds.map(([k, text]) => <option key={k} value={k}>{text}</option>)}</select></label>
      <label style={label}>Date<input name="date" type="date" required style={field} /></label>
      <label style={label}>Web page that shows it<input name="url" type="url" required placeholder="https://" style={field} /></label>
      <label style={label}>Note (optional)<input name="note" maxLength={300} style={field} /></label>
      <button disabled={pending} style={{ minHeight: 40, fontSize: 13, borderRadius: 20, background: "transparent", color: "var(--accent)", border: "1px solid var(--accent)" }}>Add signal</button>
      <span role="status" style={{ fontSize: 13, color: state?.error ? "var(--danger)" : "var(--muted)" }}>{state?.error ?? state?.saved}</span>
    </form>
  );
}

const label: React.CSSProperties = { display: "grid", gap: 4, fontSize: 12, color: "var(--muted)" };
const field: React.CSSProperties = {
  width: "100%", minHeight: 40, padding: "0 10px", fontSize: 16, color: "var(--text)", background: "var(--panel-2)", border: "1px solid var(--border)", borderRadius: 8,
};
