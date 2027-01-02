"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { SetupErrors, SetupInput } from "@/server/features/onboarding";
import { WAYS, WAY_KEYS, pastMidnight } from "@/server/core/ways";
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

const link: React.CSSProperties = { background: "none", border: 0, color: "var(--muted)", fontSize: 13, padding: "8px 0", textDecoration: "underline", cursor: "pointer" };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** Which step each field is on, so an error opens the step it belongs to. */
const STEPS: { title: string; fields: string[] }[] = [
  { title: "Business", fields: ["name", "agentName", "trade", "country", "timezone", "form"] },
  { title: "Hours and where you work", fields: ["hours", "atOnce", "ways", "serviceArea"] },
  { title: "Services and prices", fields: ["services", "notOffered"] },
  { title: "Team", fields: ["contact", "onCall"] },
  { title: "Review", fields: ["confirmed"] },
];
const REVIEW = STEPS.length - 1;
const stepOf = (key: string) => STEPS.findIndex((s) => s.fields.includes(key.split(".")[0]));

type Service = SetupInput["services"][number];
type Person = SetupInput["contact"];
/** "08:00 to 17:00" becomes two openings around lunch. Anything lunch doesn't fall inside gets an empty second one to fill in. */
function addBreak(hours: SetupInput["hours"], i: number): SetupInput["hours"] {
  const h = hours[i];
  const lunch = !pastMidnight(h) && h.open <= "11:00" && h.close >= "14:00";
  const [before, after] = lunch ? [{ ...h, close: "12:00" }, { ...h, open: "13:00" }] : [h, { ...h, open: "", close: "" }];
  return [...hours.slice(0, i), before, after, ...hours.slice(i + 1)];
}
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
    serviceArea: "", ways: [], atOnce: "", notOffered: "", services: [{ name: "", price: "", minutes: "" }], contact: nobody, onCall: null, confirmed: false,
  });
  const [pasted, setPasted] = useState("");
  const [suggestions, setSuggestions] = useState<Service[] | null>(null);

  const country = countries.find((c) => c.code === form.country) ?? countries[0];
  // What was confirmed is what was on screen: any edit takes the tick away.
  const set = (patch: Partial<SetupInput>) => setForm((f) => ({ ...f, confirmed: false, ...patch }));
  const filled = (f: SetupInput): SetupInput => ({ ...f, services: f.services.filter((s) => s.name.trim() || s.price.trim() || s.minutes?.trim()) });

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
    setForm({ ...clean, services: r.services ?? (clean.services.length ? clean.services : [{ name: "", price: "", minutes: "" }]) });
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
          <div><label style={label} htmlFor="trade">What kind of business is it?</label>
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
          <p style={hint}>
            The assistant only offers times inside these hours. Use &ldquo;Add a break&rdquo; if you close for part of the day.
            If you close after midnight, just enter the closing time, like 18:00 to 02:00.
          </p>
          <div style={{ display: "grid", gap: 8, marginBottom: 22 }}>
            {WEEK.map((day) => {
              const open = form.hours.flatMap((h, i) => (h.day === day ? [{ ...h, i }] : []));
              const change = (i: number, patch: Partial<{ open: string; close: string }>) =>
                set({ hours: form.hours.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
              const time = (h: (typeof open)[number], n: number, end: "open" | "close") => (
                <input {...field(`hours.${day}`)} id={`hours.${day}.${n}.${end}`} type="time" style={{ ...input, padding: "9px 6px", width: 132 }}
                  aria-label={`${DAYS[day]} ${end === "open" ? "opens" : "closes"}${open.length > 1 ? `, opening ${n + 1} of ${open.length}` : ""}`}
                  value={h[end]} onChange={(e) => change(h.i, { [end]: e.target.value })} />
              );
              return (
                <div key={day}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-start", minHeight: 42 }}>
                    <label style={{ display: "flex", gap: 8, alignItems: "center", width: 120, minHeight: 42, fontSize: 14 }}>
                      <input type="checkbox" checked={open.length > 0}
                        onChange={(e) => set({ hours: e.target.checked
                          ? [...form.hours, { day, open: "08:00", close: "17:00" }]
                          : form.hours.filter((x) => x.day !== day) })} />
                      {DAYS[day]}
                    </label>
                    {open.length ? (
                      <div style={{ display: "grid", gap: 6 }}>
                        {open.map((h, n) => (
                          <div key={h.i} style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                            {time(h, n, "open")}
                            <span style={{ color: "var(--muted)", fontSize: 13 }}>to</span>
                            {time(h, n, "close")}
                            {pastMidnight(h) && <span style={{ color: "var(--warn)", fontSize: 13 }}>{h.open === h.close ? "24 hours" : "the next day"}</span>}
                            {n > 0 && <button type="button" style={link} aria-label={`Remove ${DAYS[day]} opening ${n + 1}`}
                              onClick={() => { setErrors({}); set({ hours: form.hours.filter((_, j) => j !== h.i) }); }}>Remove</button>}
                          </div>
                        ))}
                        {open.length < 4 && <button type="button" style={{ ...link, justifySelf: "start" }} aria-label={`Add a break on ${DAYS[day]}`}
                          onClick={() => set({ hours: addBreak(form.hours, open.at(-1)!.i) })}>Add a break</button>}
                      </div>
                    ) : <span style={{ color: "var(--muted)", fontSize: 13, lineHeight: "42px" }}>Closed</span>}
                  </div>
                  <FieldError id={`hours.${day}`} errors={errors} />
                </div>
              );
            })}
            <FieldError id="hours" errors={errors} />
          </div>

          <div style={{ marginBottom: 22 }}>
            <label style={label} htmlFor="atOnce">How many customers can you see at the same time?</label>
            <input {...field("atOnce")} inputMode="numeric" placeholder="1" style={{ ...input, maxWidth: 132 }} value={form.atOnce} onChange={(e) => set({ atOnce: e.target.value })} />
            <FieldError id="atOnce" errors={errors} />
            <p style={{ ...hint, margin: "4px 0 0" }}>Count the people, bays, chairs or tables you can use at once. Blank means one.</p>
          </div>

          <fieldset style={{ border: 0, padding: 0, margin: "0 0 14px" }} aria-describedby={errors.ways ? "ways-error" : undefined}>
            <legend style={label}>Do you go to customers, do they come to you, or is it online? Tick all that apply.</legend>
            {WAY_KEYS.map((w, n) => (
              <label key={w} style={{ display: "flex", gap: 8, padding: "6px 0", fontSize: 14 }}>
                <input type="checkbox" id={n ? undefined : "ways"} aria-invalid={Boolean(errors.ways)} checked={form.ways!.includes(w)}
                  onChange={(e) => set({ ways: e.target.checked ? [...form.ways!, w] : form.ways!.filter((x) => x !== w) })} /> {WAYS[w].label}</label>
            ))}
            <FieldError id="ways" errors={errors} />
          </fieldset>
          {form.ways!.includes("travel") && (
            <>
              <label style={label} htmlFor="serviceArea">Which towns or areas do you go to? Separate them with commas.</label>
              <textarea {...field("serviceArea")} rows={2} style={{ ...input, resize: "vertical" }} value={form.serviceArea} onChange={(e) => set({ serviceArea: e.target.value })} />
              <FieldError id="serviceArea" errors={errors} />
            </>
          )}
        </>
      )}

      {step === 2 && (
        <>
          <p style={hint}>
            The assistant quotes these word for word, and no other price. Add conditions if there are any, like
            &ldquo;{country.symbol}89, waived if you go ahead&rdquo;. Leave the price blank for work you quote each time.
            The time it takes decides how long each booking is. Blank means an hour.
          </p>
          <div style={{ display: "grid", gap: 10 }}>
            {form.services.map((s, i) => (
              <div key={i} style={{ ...grid, gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", alignItems: "start", paddingBottom: 10, borderBottom: "1px solid var(--border)" }}>
                <div><label style={label} htmlFor={`services.${i}.name`}>Service {i + 1}</label>
                  <input {...field(`services.${i}.name`)} style={input} value={s.name} onChange={(e) => setService(i, { name: e.target.value })} />
                  <FieldError id={`services.${i}.name`} errors={errors} /></div>
                <div><label style={label} htmlFor={`services.${i}.price`}>Price ({country.symbol})</label>
                  <input {...field(`services.${i}.price`)} style={input} value={s.price} onChange={(e) => setService(i, { price: e.target.value })} />
                  <FieldError id={`services.${i}.price`} errors={errors} /></div>
                <div><label style={label} htmlFor={`services.${i}.minutes`}>How long does it take? (minutes)</label>
                  <input {...field(`services.${i}.minutes`)} inputMode="numeric" style={input} value={s.minutes ?? ""} onChange={(e) => setService(i, { minutes: e.target.value })} />
                  <FieldError id={`services.${i}.minutes`} errors={errors} />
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
            onClick={() => set({ services: [...form.services, { name: "", price: "", minutes: "" }] })}>Add a service</button>

          <div style={{ marginTop: 20 }}>
            <label style={label} htmlFor="notOffered">What do people ask for that you don&apos;t do? Separate them with commas. Leave it blank if nothing comes to mind.</label>
            <textarea {...field("notOffered")} rows={2} style={{ ...input, resize: "vertical" }} value={form.notOffered} onChange={(e) => set({ notOffered: e.target.value })} />
            <FieldError id="notOffered" errors={errors} />
            <p style={{ ...hint, margin: "4px 0 0" }}>The assistant says plainly that you don&apos;t do these, instead of booking them.</p>
          </div>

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
          <p style={hint}>Who gets a text when the assistant hands a conversation over. Urgent ones go out at any hour.</p>
          {personFields("contact", form.contact)}
          <fieldset style={{ border: 0, padding: 0, margin: "18px 0 14px" }}>
            <legend style={label}>Who should get urgent messages, day or night?</legend>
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
            <Row term="Open" step={1} go={go}>{WEEK.flatMap((d) => form.hours.filter((h) => h.day === d)).map((h, n) => <div key={n}>{DAYS[h.day]} {h.open}–{h.close}{pastMidnight(h) ? (h.open === h.close ? " (24 hours)" : " the next day") : ""}</div>)}</Row>
            <Row term="At the same time" step={1} go={go}>{form.atOnce?.trim() || "1"} {(form.atOnce?.trim() || "1") === "1" ? "customer" : "customers"}</Row>
            <Row term="Where" step={1} go={go}>{WAY_KEYS.filter((w) => form.ways!.includes(w)).map((w) => WAYS[w].label).join(". ")}.
              {form.ways!.includes("travel") && ` Areas: ${form.serviceArea}`}</Row>
            <Row term="What the assistant will quote" step={2} go={go}>
              {form.services.map((s) => <div key={s.name}>{s.name}: {s.price ? <strong>{s.price}</strong> : <span style={{ color: "var(--muted)" }}>no price, it will check with the team</span>}
                {s.minutes && <span style={{ color: "var(--muted)" }}>, {s.minutes} minutes</span>}</div>)}
            </Row>
            <Row term="What you don't do" step={2} go={go}>{form.notOffered?.trim() || "Nothing listed"}</Row>
            <Row term="Alerts" step={3} go={go}>{form.contact.name} ({form.contact.phone || "no mobile, so no texts"}). Urgent messages: {(form.onCall ?? form.contact).name}.</Row>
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
