"use client";

import { useRef, useState, useTransition } from "react";
import type { Said } from "./actions";
import s from "./outreach.module.css";

/**
 * A form that says what happened. Emptied once saved, kept as typed when
 * something is wrong: a plain form action would empty it either way, and lose
 * a pasted reply.
 */
export function Form({ action, label, children }: { action: (before: Said, form: FormData) => Promise<Said>; label: string; children: React.ReactNode }) {
  const [said, setSaid] = useState<Said>();
  const [busy, start] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  return (
    <form ref={form} className={s.form} aria-label={label} aria-busy={busy} onSubmit={(e) => {
      e.preventDefault();
      if (busy) return;
      const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
      start(async () => {
        const answer = await action(undefined, data).catch((): Said => ({ error: "That didn't save. Check your connection and sign-in, then try again." }));
        setSaid(answer);
        if (answer?.saved) form.current?.reset();
      });
    }}>
      {children}
      <p role="status" className={said?.error ? s.wrong : s.saved}>{busy ? "Saving…" : said?.error ?? said?.saved}</p>
    </form>
  );
}
