"use client";

import { useActionState } from "react";
import { savePassword } from "./actions";

const input: React.CSSProperties = { padding: "10px 12px", fontSize: 15, borderRadius: 8, border: "1px solid var(--border)", background: "var(--panel-2)", color: "var(--text)", width: "100%" };

export function PasswordForm({ email, min }: { email: string; min: number }) {
  const [state, action, pending] = useActionState(savePassword, undefined);
  return (
    <form action={action} style={{ display: "grid", gap: 12, maxWidth: 360 }}>
      <input type="hidden" name="email" autoComplete="username" value={email} readOnly />
      <label style={{ fontSize: 13, color: "var(--muted)" }}>Current password
        <input name="current" type="password" autoComplete="current-password" required style={input} /></label>
      <label style={{ fontSize: 13, color: "var(--muted)" }}>New password, at least {min} characters
        <input name="next" type="password" autoComplete="new-password" minLength={min} required style={input} /></label>
      <div><button disabled={pending} style={{ padding: "8px 14px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: 0, background: "var(--accent)", color: "#fff", cursor: "pointer" }}>
        {pending ? "Saving…" : "Change password"}</button></div>
      <p role="status" style={{ margin: 0, fontSize: 13, color: state?.error ? "var(--danger)" : "var(--accent)" }}>{state?.error ?? state?.saved}</p>
    </form>
  );
}
