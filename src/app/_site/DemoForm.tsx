"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import s from "./site.module.css";

type Fields = Record<string, string | undefined>;

const TRY_AGAIN = "We couldn't reach the server. Your details are still here: please try again.";

/** Where a plain form post (before this script loads) lands: see api/demo-request. */
const RETURNED: Record<string, string> = {
  invalid: "Some details were missing or didn't look right. Please fill in the form again.",
  busy: "We've already had several requests from your connection. Please try again in an hour.",
  failed: "Sorry, we couldn't save your request. Please try again.",
};

export function DemoForm({ trades, returned, trade = "" }: { trades: readonly string[]; returned?: string; /** Chosen already, on a page for one kind of business. */ trade?: string }) {
  const [sent, setSent] = useState(returned === "sent");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(returned ? RETURNED[returned] : undefined);
  const [fields, setFields] = useState<Fields>({});
  const form = useRef<HTMLFormElement>(null);
  const done = useRef<HTMLDivElement>(null);

  useEffect(() => { if (sent) done.current?.focus(); }, [sent]);
  // After a refused submit, go to the first field that needs fixing.
  useEffect(() => { form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(); }, [fields]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch("/api/demo-request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      const data = await res.json();
      if (res.ok) return setSent(true);
      setError(data.error ?? TRY_AGAIN);
      setFields(data.fields ?? {});
    } catch {
      setError(TRY_AGAIN);
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className={s.sent} ref={done} tabIndex={-1} role="status">
        <h3>Your request is in.</h3>
        <p>It&rsquo;s saved, and a person will read it and reply to the email address you gave. You won&rsquo;t get any automatic calls or texts.</p>
      </div>
    );
  }

  const describe = (name: string) => ({
    id: `demo-${name}`, name,
    "aria-invalid": fields[name] ? true : undefined,
    "aria-describedby": fields[name] ? `demo-${name}-error` : undefined,
  });
  const problem = (name: string) =>
    fields[name] && <span className={s.fieldError} id={`demo-${name}-error`}>{fields[name]}</span>;
  const input = (name: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, optional = false) => (
    <div className={s.field}>
      <label htmlFor={`demo-${name}`}>{label}{optional && <i> (optional)</i>}</label>
      <input {...describe(name)} required={!optional} {...props} />
      {problem(name)}
    </div>
  );

  return (
    <form ref={form} className={s.form} method="post" action="/api/demo-request" onSubmit={submit} noValidate>
      <p role="alert" className={error ? s.formError : undefined}>{error}</p>
      {input("name", "Your name", { autoComplete: "name", maxLength: 100 })}
      {input("business", "Business name", { autoComplete: "organization", maxLength: 120 })}
      <div className={s.field}>
        <label htmlFor="demo-trade">Kind of business</label>
        <select {...describe("trade")} required defaultValue={trade}>
          <option value="" disabled>Choose one</option>
          {trades.map((t) => <option key={t}>{t}</option>)}
        </select>
        {problem("trade")}
      </div>
      {input("city", "City or town", { autoComplete: "address-level2", maxLength: 100 })}
      {input("email", "Email", { type: "email", autoComplete: "email", maxLength: 254 })}
      {input("phone", "Phone", { type: "tel", autoComplete: "tel", maxLength: 40 }, true)}
      <div className={`${s.field} ${s.wide}`}>
        <label htmlFor="demo-message">Anything we should know?<i> (optional)</i></label>
        <textarea {...describe("message")} rows={3} maxLength={2000} />
        {problem("message")}
      </div>
      <div className={s.trap} aria-hidden="true">
        <label htmlFor="demo-fax_number">Leave this empty</label>
        <input id="demo-fax_number" name="fax_number" tabIndex={-1} autoComplete="off" />
      </div>
      <p className={`${s.use} ${s.wide}`}>
        We use these details to reply to you about a demo, and for nothing else. You won&rsquo;t be added to a mailing list,
        and nothing automatic will call, text or email you. <Link href="/privacy">How we handle your details</Link>
      </p>
      <button type="submit" className={`${s.cta} ${s.wide}`} aria-disabled={busy}>{busy ? "Sending…" : "Request a demo"}</button>
    </form>
  );
}
