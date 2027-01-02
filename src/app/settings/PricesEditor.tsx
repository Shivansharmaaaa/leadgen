"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { PriceEdit, PriceFailure, PriceList, PriceReview, PriceRow } from "@/server/features/prices";
import { checkPriceEdit, latestPrices, savePriceEdit } from "./actions";

const input: React.CSSProperties = {
  // 16px: iOS zooms the page when a smaller field is focused.
  padding: "9px 10px", fontSize: 16, borderRadius: 8, border: "1px solid var(--border)",
  background: "var(--panel-2)", color: "var(--text)", width: "100%",
};
const label: React.CSSProperties = { fontSize: 12, color: "var(--muted)", display: "block", marginBottom: 4 };
const button: React.CSSProperties = {
  padding: "10px 16px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: 0,
  background: "var(--accent)", color: "#0b0d10", cursor: "pointer",
};
const quiet: React.CSSProperties = { ...button, background: "transparent", color: "var(--muted)", border: "1px solid var(--border)" };
const line: React.CSSProperties = { padding: "10px 0", borderTop: "1px solid var(--border)", fontSize: 14, overflowWrap: "anywhere" };
const muted: React.CSSProperties = { color: "var(--muted)" };
const tick: React.CSSProperties = { display: "flex", gap: 10, alignItems: "flex-start", fontSize: 14, padding: "6px 0" };
const actions: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 10, marginTop: 16 };

const NO_PRICE = "no price, it will check with the team";
const MAX_ROWS = 60;
/** `key` keeps each input with its row when one above it is removed. */
type Row = PriceRow & { key: number };

export function PricesEditor({ initial }: { initial: PriceList }) {
  const [list, setList] = useState(initial);
  const [step, setStep] = useState<"view" | "edit" | "review">("view");
  const [rows, setRows] = useState<Row[]>([]);
  const [review, setReview] = useState<PriceReview | null>(null);
  const [keep, setKeep] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState("");
  const [pending, start] = useTransition();

  const nextKey = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useEffect(() => { if (moved.current) heading.current?.focus(); }, [step]);
  const go = (to: typeof step) => { moved.current = true; setErrors({}); setConflict(false); setStep(to); };

  const row = (r: PriceRow): Row => ({ ...r, key: nextKey.current++ });
  const blank = () => row({ original: null, name: "", price: "", minutes: "" });
  const edit = (): PriceEdit => ({ version: list.version, rows: rows.map(({ original, name, price, minutes }) => ({ original, name, price, minutes })), keep, confirmed });

  const run = (work: () => Promise<void>) => start(async () => {
    setErrors({});
    try { await work(); } catch { setErrors({ form: "That didn't go through. Check you're still signed in, then try again." }); }
  });
  const showFailure = (r: PriceFailure) => {
    // Row problems can only be fixed on the edit step.
    if (Object.keys(r.errors).some((k) => k.startsWith("services."))) setStep("edit");
    setErrors(r.errors);
    setConflict(Boolean(r.conflict));
    requestAnimationFrame(() => document.querySelector<HTMLElement>("#prices [aria-invalid=true]")?.focus());
  };

  const open = () => {
    setRows(list.services.length ? list.services.map((s) => row({ original: s.name, ...s })) : [blank()]);
    setSaved("");
    go("edit");
  };
  const change = (key: number, patch: Partial<PriceRow>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const check = () => run(async () => {
    // An empty new row is not a service; an emptied old one is left in, to be questioned.
    const filled = rows.filter((r) => r.original !== null || r.name.trim() || r.price.trim() || r.minutes?.trim());
    setRows(filled.length ? filled : [blank()]);
    const r = await checkPriceEdit({ ...edit(), rows: filled.map(({ original, name, price, minutes }) => ({ original, name, price, minutes })), keep: [], confirmed: false });
    if (!r.ok) { showFailure(r); return; }
    setRows(r.rows.map(row));
    setReview(r);
    setKeep([]);
    setConfirmed(false);
    go("review");
  });

  const save = () => run(async () => {
    const r = await savePriceEdit(edit());
    if (!r.ok) { showFailure(r); return; }
    setList(r.list);
    setSaved("Saved. The assistant uses these from its next reply.");
    go("view");
  });

  const reload = () => run(async () => {
    setList(await latestPrices());
    setSaved("These are the latest. Make your change again.");
    go("view");
  });

  const field = (id: string) => ({ id, "aria-invalid": Boolean(errors[id]), "aria-describedby": errors[id] ? `${id}-error` : undefined });
  const problem = (id: string) => errors[id] && (
    <div id={`${id}-error`} role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 4 }}>{errors[id]}</div>
  );
  const title = (t: string) => <h3 ref={heading} tabIndex={-1} style={{ fontSize: 15, margin: "0 0 10px", outline: "none" }}>{t}</h3>;
  const formProblem = (
    <>
      {problem("form")}
      {conflict && <button type="button" style={{ ...quiet, marginTop: 10 }} disabled={pending} onClick={reload}>Load the latest</button>}
    </>
  );

  if (step === "view") {
    return (
      <div id="prices">
        {title(list.services.length ? `${list.services.length} service${list.services.length === 1 ? "" : "s"}` : "No services yet")}
        {list.services.length === 0 && (
          <p style={{ ...muted, fontSize: 14, margin: "0 0 12px" }}>Until you add prices, the assistant offers to check with the team instead of quoting.</p>
        )}
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {list.services.map((s) => (
            <li key={s.name} style={line}>{s.name}: {s.price ? <strong>{s.price}</strong> : <span style={muted}>{NO_PRICE}</span>}{s.minutes && <span style={muted}>, {s.minutes} minutes</span>}</li>
          ))}
        </ul>
        <div style={actions}>
          <button type="button" style={button} onClick={open}>{list.services.length ? "Change services and prices" : "Add services and prices"}</button>
        </div>
        <div role="status" style={{ color: "var(--accent)", fontSize: 13, marginTop: saved ? 10 : 0 }}>{saved}</div>
      </div>
    );
  }

  if (step === "edit") {
    return (
      <form id="prices" noValidate onSubmit={(e) => { e.preventDefault(); if (!pending) check(); }}>
        {title("Change services and prices")}
        <p style={{ ...muted, fontSize: 13, margin: "0 0 14px" }}>
          Add conditions if there are any, like &ldquo;{list.symbol}89, waived if you go ahead&rdquo;, a range, or &ldquo;from {list.symbol}1,200&rdquo;.
          Leave the price blank for work you quote each time. How long it takes decides how long each booking is; blank means an hour. Nothing changes until you check and confirm it.
        </p>
        <div style={{ display: "grid", gap: 10 }}>
          {rows.map((r, i) => (
            <div key={r.key} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, alignItems: "start", paddingBottom: 10, borderBottom: "1px solid var(--border)" }}>
              <div><label style={label} htmlFor={`services.${i}.name`}>Service {i + 1}</label>
                <input {...field(`services.${i}.name`)} style={input} value={r.name} disabled={pending} onChange={(e) => change(r.key, { name: e.target.value })} />
                {problem(`services.${i}.name`)}</div>
              <div><label style={label} htmlFor={`services.${i}.price`}>Price ({list.symbol})</label>
                <input {...field(`services.${i}.price`)} style={input} value={r.price} disabled={pending} onChange={(e) => change(r.key, { price: e.target.value })} />
                {problem(`services.${i}.price`)}</div>
              <div><label style={label} htmlFor={`services.${i}.minutes`}>How long does it take? (minutes)</label>
                <input {...field(`services.${i}.minutes`)} inputMode="numeric" style={input} value={r.minutes ?? ""} disabled={pending} onChange={(e) => change(r.key, { minutes: e.target.value })} />
                {problem(`services.${i}.minutes`)}
                <button type="button" disabled={pending} aria-label={`Remove service ${i + 1}${r.name ? `, ${r.name}` : ""}`}
                  onClick={() => { setErrors({}); setRows(rows.filter((x) => x.key !== r.key)); add.current?.focus(); }}
                  style={{ background: "none", border: 0, color: "var(--muted)", fontSize: 13, padding: "8px 0" }}>Remove</button></div>
            </div>
          ))}
        </div>
        <button ref={add} type="button" style={{ ...quiet, marginTop: 10 }} disabled={pending || rows.length >= MAX_ROWS}
          onClick={() => setRows([...rows, blank()])}>Add a service</button>
        {formProblem}
        <div style={actions}>
          <button style={{ ...button, opacity: pending ? 0.6 : 1 }} disabled={pending}>{pending ? "Checking…" : "Check changes"}</button>
          <button type="button" style={quiet} disabled={pending} onClick={() => go("view")}>Cancel</button>
        </div>
      </form>
    );
  }

  const shown = review!;
  return (
    <form id="prices" noValidate onSubmit={(e) => { e.preventDefault(); if (!pending) save(); }}>
      {title("Check before saving")}
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {shown.changes.map((c) => (
          <li key={`${c.kind} ${c.name}`} style={line}>
            <span style={muted}>{c.kind === "added" ? "New" : c.kind === "removed" ? "Removed" : "Changed"}: </span>
            {c.oldName ? `${c.oldName}, now called ${c.name}` : c.name}
            {c.kind === "removed"
              ? <div style={muted}>{c.was ? `Was ${c.was}. ` : ""}The assistant will stop listing it.</div>
              : c.was === c.now ? <div style={muted}>{c.now || NO_PRICE}</div>
              : <div>{c.kind === "changed" && <span style={muted}>{c.was || "no price"} → </span>}<strong>{c.now || NO_PRICE}</strong></div>}
            {c.length && <div><span style={muted}>Takes {c.kind === "changed" ? `${c.length.was ? `${c.length.was} minutes` : "no set time"} → ` : ""}</span>
              <strong>{c.length.now ? `${c.length.now} minutes` : "no set time, so an hour"}</strong></div>}
          </li>
        ))}
      </ul>
      {!shown.rows.some((r) => r.price) && (
        <p style={{ color: "var(--warn)", fontSize: 13 }}>No prices are left, so the assistant will check with the team instead of quoting.</p>
      )}
      {shown.mentions.length > 0 && (
        <fieldset style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", margin: "14px 0 0" }}>
          <legend style={{ fontSize: 13, color: "var(--warn)", padding: "0 4px" }}>The old price is also written here</legend>
          <p style={{ ...muted, fontSize: 13, margin: "0 0 6px" }}>The assistant reads these too. Ticked ones are taken out when you save. Untick one only if it is about something else.</p>
          {shown.mentions.map((m) => (
            <label key={m.id} style={tick}>
              <input type="checkbox" checked={!keep.includes(m.id)} disabled={pending} style={{ marginTop: 3 }}
                onChange={(e) => { setConfirmed(false); setKeep(e.target.checked ? keep.filter((k) => k !== m.id) : [...keep, m.id]); }} />
              <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>{m.text} <span style={muted}>({m.where})</span></span>
            </label>
          ))}
        </fieldset>
      )}
      {shown.drafts > 0 && (
        <p style={{ color: "var(--warn)", fontSize: 13 }}>
          {shown.drafts === 1 ? "1 reply waiting in your inbox quotes" : `${shown.drafts} replies waiting in your inbox quote`} an old price. Correct it before you approve it.
        </p>
      )}
      <label style={{ ...tick, marginTop: 14 }}>
        <input {...field("confirmed")} type="checkbox" checked={confirmed} disabled={pending} onChange={(e) => setConfirmed(e.target.checked)} style={{ marginTop: 3 }} />
        These are right. The assistant will give them to customers as fact.
      </label>
      {problem("confirmed")}
      {formProblem}
      <div style={actions}>
        <button style={{ ...button, opacity: pending ? 0.6 : 1 }} disabled={pending}>{pending ? "Saving…" : "Save prices"}</button>
        <button type="button" style={quiet} disabled={pending} onClick={() => go("edit")}>Back</button>
      </div>
    </form>
  );
}
