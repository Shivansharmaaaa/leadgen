"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { pastMidnight } from "@/server/core/ways";
import type { SetupErrors } from "@/server/features/onboarding";
import type { DemoInput, listDemos } from "@/server/features/demo-kit";
import { suggestFromText } from "../setup/actions";
import { makeDemo, newLink, removeDemo, turnOff } from "./actions";

const input: React.CSSProperties = {
  // 16px: iOS zooms the page when a smaller field is focused.
  padding: "9px 10px", fontSize: 16, borderRadius: 8, border: "1px solid var(--border)",
  background: "var(--panel-2)", color: "var(--text)", width: "100%", colorScheme: "light",
};
const label: React.CSSProperties = { fontSize: 13, color: "var(--muted)", display: "block", marginBottom: 4 };
const button: React.CSSProperties = {
  minHeight: 44, padding: "10px 16px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: 0,
  background: "var(--accent)", color: "#fff", cursor: "pointer",
};
const quiet: React.CSSProperties = { ...button, background: "transparent", color: "var(--muted)", border: "1px solid var(--border)" };
const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14 };
const card: React.CSSProperties = { padding: 20, background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius)", marginBottom: 20 };
const tick: React.CSSProperties = { display: "flex", gap: 8, alignItems: "flex-start", fontSize: 14 };
const h2: React.CSSProperties = { fontSize: 18, margin: "0 0 12px" };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const STATUS = { on: "Link works until", off: "Link turned off, was due to expire", expired: "Link expired" };

type Service = DemoInput["services"][number];
type Shown = { business: string; token: string; expiresAt: string };
const blank: Service = { name: "", price: "", priceConfirmed: false };
// Fixed format and zone, so the server and the browser render the same text.
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

export function Demos({ app, demos, maxTurns, countries, trades }: {
  app: string; maxTurns: number;
  demos: Awaited<ReturnType<typeof listDemos>>;
  countries: { code: string; label: string; symbol: string; timezones: string[] }[];
  trades: { key: string; label: string }[];
}) {
  const empty: DemoInput = {
    name: "", trade: "", country: countries[0].code, timezone: countries[0].timezones[0],
    hours: [], serviceArea: "", services: [blank], confirmed: false,
  };
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<SetupErrors>({});
  const [pasted, setPasted] = useState("");
  const [found, setFound] = useState<number | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [failed, setFailed] = useState("");
  const [pending, start] = useTransition();

  const country = countries.find((c) => c.code === form.country) ?? countries[0];
  // What was confirmed is what was on screen: any edit takes the tick away.
  const set = (patch: Partial<DemoInput>) => {
    setForm((f) => ({ ...f, confirmed: false, ...patch }));
    // A problem that is being fixed stops being shown; the server checks again on submit.
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([key]) => !Object.hasOwn(patch, key.split(".")[0]))));
  };
  const setService = (i: number, patch: Partial<Service>) => set({ services: form.services.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const run = (work: () => Promise<void>) => start(async () => {
    setFailed("");
    try { await work(); } catch { setFailed("That didn't go through. Check you're still signed in, then try again."); }
  });

  const find = () => run(async () => {
    const got = await suggestFromText(pasted);
    const kept = form.services.filter((s) => s.name.trim() || s.price.trim());
    const fresh = got.filter((s) => !kept.some((k) => k.name.trim().toLowerCase() === s.name.toLowerCase()));
    const services = [...kept, ...fresh.map((s) => ({ ...s, priceConfirmed: false }))].slice(0, 60);
    set({ services: services.length ? services : [blank] });
    setFound(got.length);
  });
  const create = () => run(async () => {
    const services = form.services.filter((s) => s.name.trim() || s.price.trim());
    setForm({ ...form, services: services.length ? services : [blank] });
    const r = await makeDemo({ ...form, services });
    if (!r.ok) {
      setErrors(r.errors);
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
      return;
    }
    setShown({ business: form.name.trim(), token: r.token, expiresAt: r.expiresAt });
    setForm(empty); setErrors({}); setPasted(""); setFound(null);
  });
  const field = (key: string) => ({ id: key, "aria-invalid": Boolean(errors[key]), "aria-describedby": errors[key] ? `${key}-error` : undefined });
  const problem = (key: string) => errors[key] &&
    <div id={`${key}-error`} role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 4 }}>{errors[key]}</div>;

  return (
    <>
      {failed && <p role="alert" style={{ color: "var(--danger)", fontSize: 14 }}>{failed}</p>}
      {shown && <LinkCard key={shown.token} app={app} {...shown} />}

      <form noValidate style={card} onSubmit={(e) => { e.preventDefault(); if (!pending) create(); }}>
        <h2 style={h2}>New demo</h2>
        <div style={grid}>
          <div><label style={label} htmlFor="name">Business name</label>
            <input {...field("name")} style={input} value={form.name} onChange={(e) => set({ name: e.target.value })} />{problem("name")}</div>
          <div><label style={label} htmlFor="trade">Trade</label>
            <select {...field("trade")} style={input} value={form.trade} onChange={(e) => set({ trade: e.target.value })}>
              <option value="">Choose…</option>
              {trades.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>{problem("trade")}</div>
          <div><label style={label} htmlFor="country">Country</label>
            <select {...field("country")} style={input} value={form.country}
              onChange={(e) => set({ country: e.target.value, timezone: countries.find((c) => c.code === e.target.value)!.timezones[0] })}>
              {countries.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>{problem("country")}</div>
          <div><label style={label} htmlFor="timezone">Time zone</label>
            <select {...field("timezone")} style={input} value={form.timezone} onChange={(e) => set({ timezone: e.target.value })}>
              {country.timezones.map((z) => <option key={z} value={z}>{z.split("/")[1].replace(/_/g, " ")}</option>)}
            </select>{problem("timezone")}</div>
        </div>

        <label style={{ ...label, marginTop: 18 }} htmlFor="pasted">Paste the services or prices page from their public website</label>
        <textarea id="pasted" rows={4} maxLength={50_000} style={{ ...input, resize: "vertical" }} value={pasted} onChange={(e) => setPasted(e.target.value)} />
        <button type="button" style={{ ...quiet, marginTop: 8 }} disabled={pending || !pasted.trim()} onClick={find}>Find services and prices</button>
        <div role="status" style={{ fontSize: 14, margin: "8px 0 14px" }}>
          {found === null ? "" : found ? `${found} found and added below. Check each against the website, and remove any that are wrong.` : "No services found in that text. Type them in below."}
        </div>

        <p style={{ ...label, margin: "0 0 10px" }}>A price is used only if you tick it. Otherwise the assistant says the team will confirm the price.</p>
        {form.services.map((s, i) => (
          <div key={i} style={{ ...grid, paddingBottom: 12, marginBottom: 12, borderBottom: "1px solid var(--border)" }}>
            <div><label style={label} htmlFor={`services.${i}.name`}>Service {i + 1}</label>
              <input {...field(`services.${i}.name`)} style={input} value={s.name} onChange={(e) => setService(i, { name: e.target.value })} />{problem(`services.${i}.name`)}</div>
            <div><label style={label} htmlFor={`services.${i}.price`}>Price ({country.symbol}), if they publish one</label>
              <input {...field(`services.${i}.price`)} aria-label={`Price (${country.symbol}), if they publish one, for service ${i + 1}`} style={input} value={s.price} onChange={(e) => setService(i, { price: e.target.value, priceConfirmed: false })} />{problem(`services.${i}.price`)}
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, marginTop: 8 }}>
                <label style={tick}><input type="checkbox" aria-label={`Published or confirmed: the price for service ${i + 1}`} checked={s.priceConfirmed} disabled={!s.price.trim()} onChange={(e) => setService(i, { priceConfirmed: e.target.checked })} /> Published or confirmed</label>
                {form.services.length > 1 && <button type="button" aria-label={`Remove service ${i + 1}${s.name ? `, ${s.name}` : ""}`}
                  onClick={() => { set({ services: form.services.filter((_, j) => j !== i) }); }}
                  style={{ background: "none", border: 0, color: "var(--muted)", fontSize: 13 }}>Remove</button>}
              </div></div>
          </div>
        ))}
        {problem("services")}
        <button type="button" style={quiet} disabled={form.services.length >= 60} onClick={() => set({ services: [...form.services, blank] })}>Add a service</button>

        <fieldset style={{ border: 0, padding: 0, margin: "20px 0 14px" }}>
          <legend style={label}>Opening hours they publish. Leave all unticked if you don&apos;t know.</legend>
          {WEEK.map((d) => {
            const h = form.hours.find((x) => x.day === d);
            const last = form.hours.at(-1);
            const change = (patch: Partial<{ open: string; close: string }>) => set({ hours: form.hours.map((x) => (x.day === d ? { ...x, ...patch } : x)) });
            return (
              <div key={d}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", minHeight: 42 }}>
                  <label style={{ ...tick, width: 120 }}><input type="checkbox" checked={Boolean(h)}
                    onChange={(e) => set({ hours: e.target.checked
                      ? [...form.hours, { day: d, open: last?.open ?? "", close: last?.close ?? "" }] : form.hours.filter((x) => x.day !== d) })} />{DAYS[d]}</label>
                  {h && <>
                    <input {...field(`hours.${d}`)} type="time" aria-label={`${DAYS[d]} opens`} style={{ ...input, width: 125 }} value={h.open} onChange={(e) => change({ open: e.target.value })} />
                    <input type="time" aria-label={`${DAYS[d]} closes`} aria-invalid={Boolean(errors[`hours.${d}`])} aria-describedby={errors[`hours.${d}`] ? `hours.${d}-error` : undefined} style={{ ...input, width: 125 }} value={h.close} onChange={(e) => change({ close: e.target.value })} />
                    {pastMidnight(h) && <span style={{ color: "var(--warn)", fontSize: 14 }}>the next day</span>}
                  </>}
                </div>
                {problem(`hours.${d}`)}
              </div>
            );
          })}
          {problem("hours")}
        </fieldset>
        <label style={label} htmlFor="serviceArea">Towns or areas they say they serve, separated by commas (optional)</label>
        <input {...field("serviceArea")} style={input} value={form.serviceArea} onChange={(e) => set({ serviceArea: e.target.value })} />{problem("serviceArea")}

        <label style={{ ...tick, marginTop: 18 }}>
          <input {...field("confirmed")} type="checkbox" checked={form.confirmed} onChange={(e) => set({ confirmed: e.target.checked })} style={{ marginTop: 3 }} />
          The business publishes these services, hours, areas and ticked prices, or has confirmed them. The assistant will state them as fact.
        </label>
        {problem("confirmed")}{problem("form")}
        <button style={{ ...button, marginTop: 18, opacity: pending ? 0.6 : 1 }} disabled={pending}>{pending ? "Working…" : "Create the demo"}</button>
      </form>

      <section style={card}>
        <h2 style={h2}>Your demos ({demos.length})</h2>
        {demos.length === 0 && <p style={{ color: "var(--muted)", fontSize: 14, margin: 0 }}>None yet.</p>}
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {demos.map((d) => (
            <li key={d.id} style={{ padding: "14px 0", borderTop: "1px solid var(--border)", overflowWrap: "anywhere" }}>
              <strong>{d.business}</strong>
              <p style={{ color: "var(--muted)", fontSize: 14, margin: "4px 0 10px" }}>
                {STATUS[d.status]} {day(d.expiresAt)} · opened {d.opens} time{d.opens === 1 ? "" : "s"} · {d.turns} of {maxTurns} questions used
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button type="button" style={quiet} disabled={pending} aria-label={`Get a new link for ${d.business}`} onClick={() => {
                  if (d.status === "on" && !confirm("Links aren't stored, so this makes a new one. The link you already sent will stop working.")) return;
                  run(async () => { const link = await newLink(d.id); if (link) setShown({ business: d.business, ...link }) });
                }}>Get a new link</button>
                {d.status === "on" && <button type="button" style={quiet} disabled={pending} aria-label={`Turn off the link for ${d.business}`}
                  onClick={() => run(async () => { await turnOff(d.id); setShown(null); })}>Turn off link</button>}
                <button type="button" style={{ ...quiet, color: "var(--danger)" }} disabled={pending} aria-label={`Delete the demo for ${d.business}`} onClick={() => {
                  if (confirm(`Delete the demo for ${d.business} and every chat in it? This can't be undone.`)) run(async () => { await removeDemo(d.id); setShown(null); });
                }}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function LinkCard({ app, business, token, expiresAt }: Shown & { app: string }) {
  const link = `${app}/try/${token}`;
  const [copied, setCopied] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  // It opens above the button that made it, and it is shown only once.
  useEffect(() => heading.current?.focus(), []);
  const [note, setNote] = useState(
    `Hi, I'm [your name] from Leadgen. I made a private demo of an AI assistant answering customers' questions as ${business}, ` +
    `using only what you publish yourselves. It's clearly marked as a demo and it can't book or contact anyone.\n\n${link}\n\n` +
    `The link works until ${day(expiresAt)}. If you'd rather I deleted it now, just say so.`);
  const copy = (what: string, value: string) =>
    navigator.clipboard.writeText(value).then(() => setCopied(`${what} copied.`), () => setCopied("Couldn't copy. Select the text and copy it yourself."));
  return (
    <section style={{ ...card, borderColor: "var(--accent)" }}>
      <h2 ref={heading} tabIndex={-1} style={{ ...h2, outline: "none" }}>Link for {business}</h2>
      <p style={{ color: "var(--muted)", fontSize: 14, margin: "0 0 12px" }}>Copy it now: it isn&apos;t stored, so it can&apos;t be shown again.</p>
      {/^https?:\/\/(localhost|127\.)/.test(app) && <p style={{ color: "var(--warn)", fontSize: 14 }}>This link only opens on this computer. Set APP_URL to your public address before sending one.</p>}
      <label style={label} htmlFor="link">Link</label>
      <input id="link" readOnly style={input} value={link} onFocus={(e) => e.target.select()} />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "8px 0 16px" }}>
        <button type="button" style={button} onClick={() => copy("Link", link)}>Copy link</button>
        <a href={link} target="_blank" rel="noreferrer" style={{ ...quiet, textDecoration: "none" }}>Open it</a>
      </div>
      <label style={label} htmlFor="note">A message to send yourself, if you want one. Nothing is sent from here.</label>
      <textarea id="note" rows={8} style={{ ...input, resize: "vertical" }} value={note} onChange={(e) => setNote(e.target.value)} />
      <button type="button" style={{ ...quiet, marginTop: 8 }} onClick={() => copy("Message", note)}>Copy message</button>
      <div role="status" style={{ fontSize: 14, marginTop: 8 }}>{copied}</div>
    </section>
  );
}
