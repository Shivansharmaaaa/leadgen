"use client";

import { useActionState } from "react";
import { join } from "./actions";
import s from "../../_app/app.module.css";

export function JoinForm({ token, email, kind, min }: { token: string; email: string; kind: "reset" | "join" | "create"; min: number }) {
  const [state, action, pending] = useActionState(join, undefined);
  const has = kind === "join";
  return (
    <form action={action}>
      <input type="hidden" name="token" value={token} />
      <label className={s.field}>Email
        <input name="email" type="email" autoComplete="username" value={email} readOnly /></label>
      <label className={s.field}>{has ? "Your password" : `Choose a password, at least ${min} characters`}
        <input name="password" type="password" autoComplete={has ? "current-password" : "new-password"} minLength={has ? undefined : min} required autoFocus /></label>
      {state && <p role="alert" style={{ color: "var(--danger)", fontSize: 15, margin: 0 }}>{state.error}</p>}
      <button disabled={pending} className={s.button}>
        {pending ? "One moment…" : kind === "reset" ? "Save and sign in" : "Sign in"}</button>
    </form>
  );
}
