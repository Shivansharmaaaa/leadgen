"use client";

import { useActionState } from "react";
import { savePassword } from "./actions";
import s from "../_app/app.module.css";


export function PasswordForm({ email, min }: { email: string; min: number }) {
  const [state, action, pending] = useActionState(savePassword, undefined);
  return (
    <form action={action} style={{ display: "grid", gap: 12, maxWidth: 360 }}>
      <input type="hidden" name="email" autoComplete="username" value={email} readOnly />
      <label className={s.field}>Current password
        <input name="current" type="password" autoComplete="current-password" required /></label>
      <label className={s.field}>New password, at least {min} characters
        <input name="next" type="password" autoComplete="new-password" minLength={min} required /></label>
      <div><button disabled={pending} className={s.button}>
        {pending ? "Saving…" : "Change password"}</button></div>
      <p role="status" style={{ margin: 0, fontSize: 15, color: state?.error ? "var(--danger)" : "var(--accent)" }}>{state?.error ?? state?.saved}</p>
    </form>
  );
}
