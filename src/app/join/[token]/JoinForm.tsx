"use client";

import { useActionState } from "react";
import { join } from "./actions";

export function JoinForm({ token, email, kind, min }: { token: string; email: string; kind: "reset" | "join" | "create"; min: number }) {
  const [state, action, pending] = useActionState(join, undefined);
  const has = kind === "join";
  return (
    <form action={action} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <input type="hidden" name="token" value={token} />
      <label style={{ fontSize: 13, color: "var(--muted)" }}>Email
        <input name="email" type="email" autoComplete="username" value={email} readOnly style={{ ...input, opacity: 0.8 }} /></label>
      <label style={{ fontSize: 13, color: "var(--muted)" }}>{has ? "Your password" : `Choose a password, at least ${min} characters`}
        <input name="password" type="password" autoComplete={has ? "current-password" : "new-password"} minLength={has ? undefined : min} required autoFocus style={input} /></label>
      {state && <p role="alert" style={{ color: "var(--danger)", fontSize: 13, margin: 0 }}>{state.error}</p>}
      <button disabled={pending} style={{ padding: "10px 12px", fontSize: 15, fontWeight: 600, borderRadius: 8, border: 0, background: "var(--accent)", color: "#fff", cursor: "pointer" }}>
        {pending ? "One moment…" : kind === "reset" ? "Save and sign in" : "Sign in"}</button>
    </form>
  );
}

const input: React.CSSProperties = { display: "block", marginTop: 4, width: "100%", padding: "10px 12px", fontSize: 15, borderRadius: 8, border: "1px solid var(--border)", background: "var(--panel)", color: "var(--text)" };
