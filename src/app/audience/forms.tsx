"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import type { Brief } from "@/server/audience/plan";
import {
  downloadAudience, importResults, submitBrief, submitConsent, submitOrders, submitResult, suggest, type FormState,
} from "./actions";

type Options = { value: string; label: string }[];

const input: React.CSSProperties = {
  padding: "10px 12px", fontSize: 16, borderRadius: 8, border: "1px solid var(--border)",
  background: "var(--panel-2)", color: "var(--text)", width: "100%", fontFamily: "inherit", colorScheme: "dark",
};
const label: React.CSSProperties = { fontSize: 13, color: "var(--muted)", display: "block", marginBottom: 4 };
const button: React.CSSProperties = {
  padding: "10px 16px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: 0,
  background: "var(--accent)", color: "#06210f", cursor: "pointer",
};
const quiet: React.CSSProperties = { ...button, background: "transparent", color: "var(--text)", border: "1px solid var(--border)" };
const row: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: 12 };
const tick: React.CSSProperties = { fontSize: 14, display: "flex", gap: 8, alignItems: "center" };

function Status({ state }: { state: FormState }) {
  if (!state) return null;
  return <p role={state.error ? "alert" : "status"} style={{ margin: 0, fontSize: 14, color: state.error ? "var(--danger)" : "var(--accent)" }}>{state.error ?? state.saved}</p>;
}

function Field({ name, text, hint, error, children }: {
  name: string; text: string; hint?: string; error?: string; children: (a11y: { id: string; name: string; style: React.CSSProperties; "aria-describedby"?: string; "aria-invalid"?: boolean }) => React.ReactNode;
}) {
  const note = error ?? hint;
  return (
    <div>
      <label style={label} htmlFor={`a-${name}`}>{text}</label>
      {children({ id: `a-${name}`, name, style: input, ...(note ? { "aria-describedby": `a-${name}-note` } : {}), ...(error ? { "aria-invalid": true } : {}) })}
      {note && <p id={`a-${name}-note`} style={{ margin: "4px 0 0", fontSize: 12, color: error ? "var(--danger)" : "var(--muted)" }}>{note}</p>}
    </div>
  );
}

const pick = (options: Options) => options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>);

export function BriefForm({ brief, kinds, currency }: { brief: Brief | null; kinds: Options; currency: string }) {
  const [state, action, pending] = useActionState(submitBrief, undefined);
  const e = state?.errors ?? {};
  // React empties an uncontrolled form after its action, so what was typed comes back with the errors.
  const v = (k: keyof Brief) => state?.values?.[k] ?? (brief ? String(brief[k]) : "");
  const on = (k: "videos" | "customerList") => (state?.values ? state.values[k] === "on" : Boolean(brief?.[k]));
  const box = useRef<HTMLDetailsElement>(null);
  // After an error go to the first wrong answer; after saving, to the plan, which is further up the page.
  useEffect(() => {
    if (state?.errors) box.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus();
    if (state?.saved) {
      if (box.current) box.current.open = false;
      document.getElementById("next-step")?.focus();
    }
  }, [state]);
  return (
    <details ref={box} open={!brief}>
    <summary style={{ cursor: "pointer", padding: "4px 0", marginBottom: 10 }}>{brief ? `${brief.sells}: change the brief` : "About your business"}</summary>
    <form action={action} key={JSON.stringify(state?.values ?? brief)} style={{ display: "grid", gap: 14 }}>
      <div style={row}>
        <Field name="kind" text="Kind of business" error={e.kind}>{(p) => <select {...p} defaultValue={v("kind") || "local_service"}>{pick(kinds)}</select>}</Field>
        <Field name="sells" text="What you sell" error={e.sells}>{(p) => <input {...p} defaultValue={v("sells")} placeholder="Dog grooming, emergency plumbing or linen shirts" maxLength={120} required />}</Field>
      </div>
      <div style={row}>
        <Field name="price" text={`Typical sale (${currency})`} error={e.price}>{(p) => <input {...p} inputMode="decimal" defaultValue={v("price")} required />}</Field>
        <Field name="marginPct" text="What you keep before ads (%)" hint="After materials, delivery and labour" error={e.marginPct}>{(p) => <input {...p} inputMode="decimal" defaultValue={v("marginPct")} required />}</Field>
        <Field name="orders" text="Times a customer buys" hint="1 if most buy once" error={e.orders}>{(p) => <input {...p} inputMode="decimal" defaultValue={v("orders") || "1"} />}</Field>
        <Field name="monthlyBudget" text={`Monthly ad budget (${currency})`} hint="0 is fine" error={e.monthlyBudget}>{(p) => <input {...p} inputMode="decimal" defaultValue={v("monthlyBudget")} />}</Field>
      </div>
      <Field name="whoBuys" text="Who buys today, and when" hint="Describe the situation, not private traits" error={e.whoBuys}>{(p) => <textarea {...p} rows={2} defaultValue={v("whoBuys")} placeholder="Homeowners with a leak, or people packing for a summer trip" />}</Field>
      <div style={row}>
        <Field name="area" text="Where you work or ship to" error={e.area}>{(p) => <input {...p} defaultValue={v("area")} required />}</Field>
        <Field name="site" text="Website" error={e.site}>{(p) => <input {...p} defaultValue={v("site")} />}</Field>
        <Field name="socials" text="Social accounts" error={e.socials}>{(p) => <input {...p} defaultValue={v("socials")} />}</Field>
      </div>
      <label style={tick}><input type="checkbox" name="videos" defaultChecked={on("videos")} /> We have videos of the product or work</label>
      <label style={tick}><input type="checkbox" name="customerList" defaultChecked={on("customerList")} /> We have a customer list</label>
      <div><button style={button} disabled={pending}>{pending ? "Saving…" : brief ? "Update the plan" : "Make my plan"}</button></div>
      {state?.errors && <Status state={{ error: "Some answers need fixing." }} />}
    </form>
    {state?.saved && <Status state={{ saved: state.saved }} />}
    </details>
  );
}

export function CopyBrief({ text, name }: { text: string; name: string }) {
  const [said, setSaid] = useState("");
  const copy = () => navigator.clipboard.writeText(text).then(() => setSaid("Copied"), () => setSaid("Couldn't copy. Select the text instead."));
  return (
    <details style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: "12px 14px", background: "var(--panel)" }}>
      <summary style={{ cursor: "pointer", fontWeight: 600, padding: "4px 0" }}>{name}</summary>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 13, lineHeight: 1.5, fontFamily: "inherit" }}>{text}</pre>
      <button type="button" onClick={copy} style={quiet}>Copy</button> <span role="status" style={{ fontSize: 13, color: "var(--muted)" }}>{said}</span>
    </details>
  );
}

export function ResultForms({ tests, currency, today, csvHeader, example, sales }: { tests: Options; currency: string; today: string; csvHeader: string; example: string; sales: string }) {
  const [one, addOne, adding] = useActionState(submitResult, undefined);
  const was = (k: string) => one?.values?.[k] ?? "";
  const [many, addMany, importing] = useActionState(importResults, undefined);
  return (
    <div style={{ display: "grid", gap: 20 }}>
      <form action={addOne} key={JSON.stringify(one?.values ?? null)} style={{ display: "grid", gap: 12 }}>
        <Field name="test" text="Test">{(p) => <select {...p} defaultValue={was("test") || tests[0]?.value}>{pick(tests)}</select>}</Field>
        <div style={row}>
          <Field name="start" text="From">{(p) => <input {...p} defaultValue={was("start")} type="date" max={today} required />}</Field>
          <Field name="end" text="To">{(p) => <input {...p} defaultValue={was("end")} type="date" max={today} required />}</Field>
        </div>
        <div style={{ ...row, gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
          <Field name="spend" text={`Spent (${currency})`}>{(p) => <input {...p} defaultValue={was("spend")} inputMode="decimal" required />}</Field>
          <Field name="clicks" text="Clicks">{(p) => <input {...p} defaultValue={was("clicks")} inputMode="numeric" />}</Field>
          <Field name="leads" text="Enquiries">{(p) => <input {...p} defaultValue={was("leads")} inputMode="numeric" />}</Field>
          <Field name="sales" text={sales} hint="0 if none">{(p) => <input {...p} defaultValue={was("sales")} inputMode="numeric" required />}</Field>
          <Field name="revenue" text={`Revenue (${currency})`} hint="Blank uses your typical sale">{(p) => <input {...p} defaultValue={was("revenue")} inputMode="decimal" />}</Field>
        </div>
        <div><button style={button} disabled={adding}>{adding ? "Saving…" : "Add result"}</button></div>
        <Status state={one} />
      </form>
      <details>
        <summary style={{ cursor: "pointer", fontSize: 14, padding: "6px 0" }}>Paste several from a spreadsheet</summary>
        <form action={addMany} key={many?.values?.csv ?? ""} style={{ display: "grid", gap: 10, marginTop: 10 }}>
          <Field name="csv" text="Comma-separated, with this first line" hint="Name each advert with its test code from the campaign brief, so rows match.">
            {(p) => <textarea {...p} rows={5} placeholder={`${csvHeader}\n${example}`} defaultValue={many?.values?.csv ?? `${csvHeader}\n`} style={{ ...input, fontSize: 13, fontFamily: "ui-monospace, monospace" }} />}</Field>
          <div><button style={quiet} disabled={importing}>{importing ? "Saving…" : "Import"}</button></div>
          <Status state={many} />
        </form>
      </details>
    </div>
  );
}

export function OrdersForm({ header, maxBytes }: { header: string; maxBytes: number }) {
  const [state, action, pending] = useActionState(submitOrders, undefined);
  return (
    <form action={action} key={state?.values?.orders ?? ""} style={{ display: "grid", gap: 12, marginTop: 10 }}>
      <Field name="file" text="CSV file" hint="In Shopify: Orders, Export, CSV for Excel or plain CSV. 5,000 orders and 5 MB at most in one go.">
        {(p) => <input {...p} type="file" accept=".csv,text/csv"
          onChange={(e) => e.target.setCustomValidity((e.target.files?.[0]?.size ?? 0) > maxBytes ? "That file is over 5 MB. Export a shorter period." : "")} />}</Field>
      <Field name="orders" text="Or paste them, with this first line" hint="Status can be paid, refunded, cancelled or abandoned (a checkout nobody finished). Dates look like 2027-01-31.">
        {(p) => <textarea {...p} rows={4} placeholder={`${header}\nsam@example.com,Sam Lee,2026-12-01,Linen shirt,45.00,paid`} defaultValue={state?.values?.orders} style={{ ...input, fontSize: 13, fontFamily: "ui-monospace, monospace" }} />}</Field>
      <div><button style={quiet} disabled={pending}>{pending ? "Adding…" : "Add orders"}</button></div>
      <Status state={state} />
      {Boolean(state?.problems?.length) && (
        <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13, color: "var(--warn)" }}>
          {state!.problems!.slice(0, 20).map((p) => <li key={p}>{p}</li>)}
          {state!.problems!.length > 20 && <li>And {state!.problems!.length - 20} more.</li>}
        </ul>
      )}
    </form>
  );
}

export function ListForms({ formats, seeds, wording }: { formats: Options; seeds: Options; wording: string }) {
  const [out, run, running] = useActionState(downloadAudience, undefined);
  const [state, record, recording] = useActionState(submitConsent, undefined);
  const [href, setHref] = useState("");
  const csv = out?.ok ? out.csv : null;
  useEffect(() => {
    if (!csv) return setHref("");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    setHref(url);
    return () => URL.revokeObjectURL(url);
  }, [csv]);
  return (
    <div style={{ display: "grid", gap: 20 }}>
      <form action={run} style={{ display: "grid", gap: 12 }}>
        <div style={row}>
          <Field name="format" text="Platform">{(p) => <select {...p}>{pick(formats)}</select>}</Field>
          <Field name="seed" text="Who">{(p) => <select {...p}>{pick(seeds)}</select>}</Field>
        </div>
        <div><button style={quiet} disabled={running}>{running ? "Checking…" : "Prepare the file"}</button></div>
        {out && !out.ok && <p role="status" style={{ margin: 0, fontSize: 14, color: "var(--warn)" }}>{out.reason}</p>}
        {out?.ok && (
          <p role="status" style={{ margin: 0, fontSize: 14 }}>
            {href && <a href={href} download="audience.csv" style={{ color: "var(--accent)" }}>Download {out.people} hashed {out.people === 1 ? "entry" : "entries"}</a>}
            {out.warning && <span style={{ color: "var(--warn)" }}> {out.warning}</span>}
          </p>
        )}
      </form>
      <details>
        <summary style={{ cursor: "pointer", fontSize: 14, padding: "6px 0" }}>Record who agreed, or withdrew</summary>
        <form action={record} key={JSON.stringify(state?.values ?? null)} style={{ display: "grid", gap: 12, marginTop: 10 }}>
          <Field name="people" text="Their emails or phone numbers, one per line">{(p) => <textarea {...p} rows={3} required defaultValue={state?.values?.people} />}</Field>
          <Field name="decision" text="What they did">{(p) => <select {...p} defaultValue={state?.values?.decision ?? "agreed"}><option value="agreed">Agreed to ad matching</option><option value="withdrew">Withdrew</option></select>}</Field>
          <Field name="wording" text="The exact words they agreed to" hint={`Wording you can add to a form, as an unticked box: “${wording}”`}>{(p) => <textarea {...p} rows={3} defaultValue={state?.values?.wording} />}</Field>
          <div><button style={quiet} disabled={recording}>{recording ? "Saving…" : "Record"}</button></div>
          <Status state={state} />
        </form>
      </details>
    </div>
  );
}

export function Suggestions({ names }: { names: Record<string, string> }) {
  const [state, action, pending] = useActionState(suggest, undefined);
  return (
    <form action={action} style={{ marginTop: 14 }}>
      <button style={quiet} disabled={pending}>{pending ? "Thinking…" : "Suggest more wording with AI"}</button>
      <Status state={state?.error ? { error: state.error } : undefined} />
      {state?.ideas?.map((i) => (
        <div key={i.segment} style={{ marginTop: 12, fontSize: 14 }}>
          <strong>{names[i.segment]}</strong> <span style={{ color: "var(--warn)", fontSize: 12 }}>AI-suggested, not checked</span>
          <ul style={{ margin: "4px 0", paddingLeft: 20 }}>{i.hooks.map((h) => <li key={h}>{h}</li>)}</ul>
          {i.words.length > 0 && <p style={{ margin: 0, color: "var(--muted)" }}>Phrases: {i.words.join(", ")}</p>}
        </div>
      ))}
    </form>
  );
}
