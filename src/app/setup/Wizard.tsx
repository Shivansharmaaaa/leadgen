"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { SetupErrors, SetupInput } from "@/server/features/onboarding";
import { checkSetup, finishSetup, suggestFromText } from "./actions";

const input: React.CSSProperties = {
  // 16px: iOS zooms the page when a smaller field is focused.
  padding: "9px 10px", fontSize: 16, borderRadius: 8, border: "1px solid var(--border)",
  background: "var(--panel-2)", color: "var(--text)", width: "100%",
};
const label: React.CSSProperties = { fontSize: 13, color: "var(--muted)", display: "block", marginBottom: 4 };
const button: React.CSSProperties = {
  padding: "10px 16px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: 0,
  background: "var(--accent)", color: "#0b0d10", cursor: "pointer",
};
const quiet: React.CSSProperties = { ...button, background: "transparent", color: "var(--muted)", border: "1px solid var(--border)" };
const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14 };
const hint: React.CSSProperties = { color: "var(--muted)", fontSize: 13, margin: "0 0 14px" };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** Which step each field is on, so an error opens the step it belongs to. */
const STEPS: { title: string; fields: string[] }[] = [
  { title: "Business", fields: ["name", "agentName", "trade", "country", "timezone", "form"] },
  { title: "Hours and area", fields: ["hours", "serviceArea"] },
  { title: "Services and prices", fields: ["services"] },
  { title: "Team", fields: ["contact", "onCall"] },
  { title: "Review", fields: ["confirmed"] },
];
const REVIEW = STEPS.length - 1;
const stepOf = (key: string) => STEPS.findIndex((s) => s.fields.includes(key.split(".")[0]));

type Service = SetupInput["services"][number];
type Person = SetupInput["contact"];
const nobody: Person = { name: "", email: "", phone: "" };

export function Wizard({ countries, trades }: {
  countries: { code: string; label: string; symbol: string; timezones: string[] }[];
  trades: { key: string; label: string }[];
}) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<SetupErrors>({});
  const [failed, setFailed] = useState("");
  const [pending, start] = useTransition();
  const [created, setCreated] = useState(false);
  const [form, setForm] = useState<SetupInput>({
    name: "", agentName: "Alex", trade: "", country: countries[0].code, timezone: countries[0].timezones[0],
    hours: [1, 2, 3, 4, 5].map((day) => ({ day, open: "08:00", close: "17:00" })),
    serviceArea: "", services: [{ name: "", price: "" }], contact: nobody, onCall: null, confirmed: false,
  });
  const [pasted, setPasted] = useState("");
  const [suggestions, setSuggestions] = useState<Service[] | null>(null);

  const country = countries.find((c) => c.code === form.country) ?? countries[0];
  // What was confirmed is what was on screen: any edit takes the tick away.
  const set = (patch: Partial<SetupInput>) => setForm((f) => ({ ...f, confirmed: false, ...patch }));
  const filled = (f: SetupInput): SetupInput => ({ ...f, services: f.services.filter((s) => s.name.trim() || s.price.trim()) });

  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => { if (moved.current) heading.current?.focus(); }, [step]);
  const go = (n: number) => { moved.current = true; setFailed(""); setStep(n); };

  const showErrors = (found: SetupErrors) => {
    setErrors(found);
    requestAnimationFrame(() => document.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
  };
  const run = (work: () => Promise<void>) => start(async () => {
    setFailed("");
    try { await work(); } catch { setFailed("That didn't go through. Check you're still signed in, then try again."); }
  });

  const next = () => run(async () => {
    const clean = filled(form);
    const r = await checkSetup(clean);
    const here = Object.fromEntries(Object.entries(r.errors).filter(([k]) => stepOf(k) <= step));
    setForm({ ...clean, services: r.services ?? (clean.services.length ? clean.services : [{ name: "", price: "" }]) });
    const first = Math.min(...Object.keys(here).map(stepOf));
    if (Number.isFinite(first)) { if (first !== step) setStep(first); showErrors(here); return; }
    setErrors({});
    go(step + 1);
  });

  const finish = () => run(async () => {
    const r = await finishSetup(form);
    if ("slug" in r) { setCreated(true); router.push(`/setup/done?b=${encodeURIComponent(r.slug)}`); return; }
    const first = Math.min(...Object.keys(r.errors).map(stepOf));
    if (first !== step && first >= 0) setStep(first);
    showErrors(r.errors);
  });

  const field = (key: string) => ({ id: key, "aria-invalid": Boolean(errors[key]), "aria-describedby": errors[key] ? `${key}-error` : undefined });
  const setService = (i: number, patch: Partial<Service>) => set({ services: form.services.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const has = (s: Service) => form.services.some((x) => x.name.trim().toLowerCase() === s.name.toLowerCase());

  const personFields = (key: "contact" | "onCall", p: Person) => (
    <div style={grid}>
      <div><label style={label} htmlFor={`${key}.name`}>Name</label>
        <input {...field(`${key}.name`)} style={input} value={p.name} onChange={(e) => set({ [key]: { ...p, name: e.target.value } })} />
        <FieldError id={`${key}.name`} errors={errors} /></div>
      <div><label style={label} htmlFor={`${key}.email`}>Email</label>
        <input {...field(`${key}.email`)} type="email" style={input} value={p.email} onChange={(e) => set({ [key]: { ...p, email: e.target.value } })} />
        <FieldError id={`${key}.email`} errors={errors} /></div>
      <div><label style={label} htmlFor={`${key}.phone`}>Mobile for alerts</label>
        <input {...field(`${key}.phone`)} type="tel" style={input} value={p.phone} onChange={(e) => set({ [key]: { ...p, phone: e.target.value } })} />
        <FieldError id={`${key}.phone`} errors={errors} /></div>
    </div>
  );

  return (
    <form noValidate onSubmit={(e) => { e.preventDefault(); if (pending || created) return; if (step === REVIEW) finish(); else next(); }}
      style={{ padding: 20, background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius)" }}>
      <p style={{ fontSize: 13, color: "var(--muted)", margin: 0 }}>Step {step + 1} of {STEPS.length}</p>
      <h2 ref={heading} tabIndex={-1} style={{ fontSize: 18, margin: "2px 0 14px", outline: "none" }}>{STEPS[step].title}</h2>

      {step === 0 && (
        <div style={grid}>
          <div><label style={label} htmlFor="name">Business name</label>
            <input {...field("name")} style={input} value={form.name} onChange={(e) => set({ name: e.target.value })} autoComplete="organization" />
            <FieldError id="name" errors={errors} /></div>
          <div><label style={label} htmlFor="trade">Trade</label>
            <select {...field("trade")} style={input} value={form.trade} onChange={(e) => set({ trade: e.target.value })}>
              <option value="">Choose…</option>
              {trades.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
            <FieldError id="trade" errors={errors} /></div>
          <div><label style={label} htmlFor="country">Country</label>
            <select {...field("country")} style={input} value={form.country}
              onChange={(e) => set({ country: e.target.value, timezone: countries.find((c) => c.code === e.target.value)!.timezones[0] })}>
              {countries.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
            <FieldError id="country" errors={errors} /></div>
          <div><label style={label} htmlFor="timezone">Time zone</label>
            <select {...field("timezone")} style={input} value={form.timezone} onChange={(e) => set({ timezone: e.target.value })}>
              {country.timezones.map((z) => <option key={z} value={z}>{z.split("/")[1].replace(/_/g, " ")}</option>)}
            </select>
            <FieldError id="timezone" errors={errors} /></div>
          <div><label style={label} htmlFor="agentName">The assistant&apos;s name</label>
            <input {...field("agentName")} style={input} value={form.agentName} onChange={(e) => set({ agentName: e.target.value })} />
            <FieldError id="agentName" errors={errors} /></div>
        </div>
      )}

      {step === 1 && (
        <>
          <p style={hint}>The assistant only offers visits inside these hours.</p>
          <div style={{ display: "grid", gap: 8, marginBottom: 18 }}>
            {WEEK.map((day) => {
              const h = form.hours.find((x) => x.day === day);
              const change = (patch: Partial<{ open: string; close: string }>) =>
                set({ hours: form.hours.map((x) => (x.day === day ? { ...x, ...patch } : x)) });
              return (
                <div key={day}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", minHeight: 42 }}>
                    <label style={{ display: "flex", gap: 8, alignItems: "center", width: 120, fontSize: 14 }}>
                      <input type="checkbox" checked={Boolean(h)}
                        onChange={(e) => set({ hours: e.target.checked
                          ? [...form.hours, { day, open: "08:00", close: "17:00" }]
                          : form.hours.filter((x) => x.day !== day) })} />
                      {DAYS[day]}
                    </label>
                    {h ? (
                      <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input {...field(`hours.${day}`)} type="time" aria-label={`${DAYS[day]} opens`} style={{ ...input, padding: "9px 6px", width: 132 }} value={h.open} onChange={(e) => change({ open: e.target.value })} />
                        <span style={{ color: "var(--muted)", fontSize: 13 }}>to</span>
                        <input type="time" aria-label={`${DAYS[day]} closes`} aria-invalid={Boolean(errors[`hours.${day}`])} style={{ ...input, padding: "9px 6px", width: 132 }} value={h.close} onChange={(e) => change({ close: e.target.value })} />
                      </span>
                    ) : <span style={{ color: "var(--muted)", fontSize: 13 }}>Closed</span>}
                  </div>
                  <FieldError id={`hours.${day}`} errors={errors} />
                </div>
              );
            })}
            <FieldError id="hours" errors={errors} />
          </div>
          <label style={label} htmlFor="serviceArea">Towns or areas served, separated by commas</label>
          <textarea {...field("serviceArea")} rows={2} style={{ ...input, resize: "vertical" }} value={form.serviceArea} onChange={(e) => set({ serviceArea: e.target.value })} />
          <FieldError id="serviceArea" errors={errors} />
        </>
      )}

      {step === 2 && (
        <>
          <p style={hint}>
            The assistant quotes these word for word, and no other price. Add conditions if there are any, like
            &ldquo;{country.symbol}89, waived if you go ahead with the repair&rdquo;. Leave the price blank for work you quote on site.
          </p>
          <div style={{ display: "grid", gap: 10 }}>
            {form.services.map((s, i) => (
              <div key={i} style={{ ...grid, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", alignItems: "start", paddingBottom: 10, borderBottom: "1px solid var(--border)" }}>
                <div><label style={label} htmlFor={`services.${i}.name`}>Service {i + 1}</label>
                  <input {...field(`services.${i}.name`)} style={input} value={s.name} onChange={(e) => setService(i, { name: e.target.value })} />
                  <FieldError id={`services.${i}.name`} errors={errors} /></div>
                <div><label style={label} htmlFor={`services.${i}.price`}>Price ({country.symbol})</label>
                  <input {...field(`services.${i}.price`)} style={input} value={s.price} onChange={(e) => setService(i, { price: e.target.value })} />
                  <FieldError id={`services.${i}.price`} errors={errors} />
                  {form.services.length > 1 && (
                    <button type="button" aria-label={`Remove service ${i + 1}${s.name ? `, ${s.name}` : ""}`}
                      onClick={() => { setErrors({}); set({ services: form.services.filter((_, j) => j !== i) }); }}
                      style={{ background: "none", border: 0, color: "var(--muted)", fontSize: 13, padding: "6px 0" }}>Remove</button>
                  )}</div>
              </div>
            ))}
          </div>
          <FieldError id="services" errors={errors} />
          <button type="button" style={{ ...quiet, marginTop: 10 }} disabled={form.services.length >= 60}
            onClick={() => set({ services: [...form.services, { name: "", price: "" }] })}>Add a service</button>

          <details style={{ marginTop: 20, fontSize: 14 }}>
            <summary style={{ cursor: "pointer", color: "var(--muted)" }}>Or paste text from their website</summary>
            <label style={{ ...label, marginTop: 10 }} htmlFor="pasted">Copy the services or prices page and paste it here</label>
            <textarea id="pasted" rows={5} maxLength={50_000} style={{ ...input, resize: "vertical" }} value={pasted} onChange={(e) => setPasted(e.target.value)} />
            <button type="button" style={{ ...quiet, marginTop: 8 }} disabled={pending || !pasted.trim()}
              onClick={() => run(async () => setSuggestions(await suggestFromText(pasted)))}>Find services and prices</button>
            <div role="status" style={{ marginTop: 12 }}>
              {suggestions && (suggestions.length === 0
                ? "No services found in that text. Type them in above."
                : `${suggestions.length} found. Check each one against the website before adding it.`)}
            </div>
            <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0" }}>
              {suggestions?.map((s) => (
                <li key={s.name} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 0", borderTop: "1px solid var(--border)" }}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{s.name}
                    <span style={{ color: "var(--muted)" }}> · {s.price || "no price found"}</span></span>
                  <button type="button" style={{ ...quiet, padding: "6px 12px" }} disabled={has(s) || form.services.length >= 60} aria-label={`Add ${s.name}`}
                    onClick={() => set({ services: [...form.services.filter((x) => x.name.trim() || x.price.trim()), s] })}>{has(s) ? "Added" : "Add"}</button>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}

      {step === 3 && (
        <>
          <p style={hint}>Who gets a text when the assistant hands a conversation over. Emergencies go to whoever is on call, at any hour.</p>
          {personFields("contact", form.contact)}
          <fieldset style={{ border: 0, padding: 0, margin: "18px 0 14px" }}>
            <legend style={label}>Who is on call for emergencies?</legend>
            <label style={{ display: "flex", gap: 8, padding: "6px 0", fontSize: 14 }}>
              <input type="radio" name="oncall" checked={form.onCall === null} onChange={() => set({ onCall: null })} /> The same person</label>
            <label style={{ display: "flex", gap: 8, padding: "6px 0", fontSize: 14 }}>
              <input type="radio" name="oncall" checked={form.onCall !== null} onChange={() => set({ onCall: nobody })} /> Someone else</label>
          </fieldset>
          {form.onCall && personFields("onCall", form.onCall)}
        </>
      )}

      {step === REVIEW && (
        <>
          <dl style={{ margin: 0, fontSize: 14 }}>
            <Row term="Business" step={0} go={go}>{form.name}, {trades.find((t) => t.key === form.trade)?.label.toLowerCase()}, {country.label} ({form.timezone.split("/")[1].replace(/_/g, " ")} time). The assistant is {form.agentName}.</Row>
            <Row term="Open" step={1} go={go}>{WEEK.flatMap((d) => form.hours.filter((h) => h.day === d)).map((h) => <div key={h.day}>{DAYS[h.day]} {h.open}–{h.close}</div>)}</Row>
            <Row term="Area" step={1} go={go}>{form.serviceArea}</Row>
            <Row term="What the assistant will quote" step={2} go={go}>
              {form.services.map((s) => <div key={s.name}>{s.name}: {s.price ? <strong>{s.price}</strong> : <span style={{ color: "var(--muted)" }}>no price, it will check with the team</span>}</div>)}
            </Row>
            <Row term="Alerts" step={3} go={go}>{form.contact.name} ({form.contact.phone || "no mobile, so no texts"}). On call: {(form.onCall ?? form.contact).name}.</Row>
          </dl>
          <label style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 18, fontSize: 14 }}>
            <input {...field("confirmed")} type="checkbox" checked={form.confirmed} onChange={(e) => set({ confirmed: e.target.checked })} style={{ marginTop: 3 }} />
            The business has confirmed these prices and hours. The assistant will give them to customers as fact.
          </label>
          <FieldError id="confirmed" errors={errors} />
        </>
      )}

      {failed && <p role="alert" style={{ color: "var(--danger)", fontSize: 14 }}>{failed}</p>}
      <div style={{ display: "flex", gap: 10, marginTop: 24 }}>
        {step > 0 && <button type="button" style={quiet} disabled={pending || created} onClick={() => go(step - 1)}>Back</button>}
        <button style={{ ...button, opacity: pending || created ? 0.6 : 1 }} disabled={pending || created}>
          {step === REVIEW ? (pending || created ? "Creating…" : "Create the business") : pending ? "Checking…" : "Next"}</button>
      </div>
    </form>
  );
}

function FieldError({ id, errors }: { id: string; errors: SetupErrors }) {
  return errors[id] ? <div id={`${id}-error`} role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 4 }}>{errors[id]}</div> : null;
}

function Row({ term, step, go, children }: { term: string; step: number; go: (n: number) => void; children: React.ReactNode }) {
  return (
    <div style={{ padding: "10px 0", borderTop: "1px solid var(--border)" }}>
      <dt style={{ color: "var(--muted)", fontSize: 13, display: "flex", justifyContent: "space-between" }}>{term}
        <button type="button" aria-label={`Change ${term.toLowerCase()}`} onClick={() => go(step)}
          style={{ background: "none", border: 0, color: "var(--accent)", fontSize: 13, padding: 0 }}>Change</button></dt>
      <dd style={{ margin: "2px 0 0", overflowWrap: "anywhere" }}>{children}</dd>
    </div>
  );
}
