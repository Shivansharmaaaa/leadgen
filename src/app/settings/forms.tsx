"use client";

import { useActionState } from "react";
import {
  saveBusiness, saveStaff, newIntakeKey, turnOffIntake, saveOrigins, saveWebhook, saveSpend, newCalendarLink, type ActionState,
} from "./actions";
import { button, code, input, label, quiet, tick } from "../_app/styles";


function Status({ state }: { state: ActionState }) {
  if (!state) return null;
  return (
    <div role="status" style={{ marginTop: 8, fontSize: 15 }}>
      {state.error && <span style={{ color: "var(--danger)" }}>{state.error}</span>}
      {state.saved && <span style={{ color: "var(--accent)" }}>{state.saved}</span>}
      {state.reveal && (
        <code style={code}>{state.reveal}</code>
      )}
    </div>
  );
}

export function BusinessForm(p: { businessName: string; agentName: string; asrContext: string }) {
  const [state, action, pending] = useActionState(saveBusiness, undefined);
  return (
    <form action={action} style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
        <div><label style={label} htmlFor="bn">Business name</label>
          <input id="bn" name="businessName" defaultValue={p.businessName} style={input} required /></div>
        <div><label style={label} htmlFor="an">The assistant's name</label>
          <input id="an" name="agentName" defaultValue={p.agentName} style={input} required /></div>
      </div>
      <div><label style={label} htmlFor="asr">Words it may mishear on calls (optional)</label>
        <textarea id="asr" name="asrContext" defaultValue={p.asrContext} rows={2} style={{ ...input, resize: "vertical" }}
          placeholder="this is a heating and cooling business: 'an answer' is almost certainly 'an AC'" /></div>
      <div><button style={button} disabled={pending}>{pending ? "Saving…" : "Save"}</button></div>
      <Status state={state} />
    </form>
  );
}

export function StaffForm(p: {
  id?: string; name?: string; email?: string; phone?: string | null; role?: string; alerts?: boolean; onCall?: boolean;
}) {
  const [state, action, pending] = useActionState(saveStaff, undefined);
  return (
    <form action={action} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8, alignItems: "end" }}>
      {p.id && <input type="hidden" name="id" value={p.id} />}
      <label style={label}>Name<input name="name" defaultValue={p.name} style={input} required /></label>
      <label style={label}>Email<input name="email" type="email" defaultValue={p.email} style={input} required /></label>
      <label style={label}>Mobile for alerts<input name="phone" defaultValue={p.phone ?? ""} style={input} placeholder="(617) 555-0100" /></label>
      <label style={label}>Role<input name="role" defaultValue={p.role ?? "tech"} style={input} /></label>
      <label style={tick}>
        <input type="checkbox" name="alerts" defaultChecked={p.alerts ?? true} /> Handover texts</label>
      <label style={tick}>
        <input type="checkbox" name="onCall" defaultChecked={p.onCall ?? false} /> On call (emergencies)</label>
      <div><button style={p.id ? quiet : button} disabled={pending}>{pending ? "…" : p.id ? "Update" : "Add"}</button></div>
      <div style={{ gridColumn: "1 / -1" }}><Status state={state} /></div>
    </form>
  );
}

export function IntakePanel({ enabled, endpoint }: { enabled: boolean; endpoint: string }) {
  const [rotated, rotate, rotating] = useActionState(newIntakeKey, undefined);
  const [off, turnOff, turningOff] = useActionState(turnOffIntake, undefined);
  return (
    <div>
      <p style={{ fontSize: 15, color: "var(--muted)", margin: "0 0 8px" }}>
        {enabled ? "On." : "Off: no key yet."} Send leads from your website form, Zapier, Angi or Thumbtack to
      </p>
      <code style={code}>
        POST {endpoint} with header x-intake-key: &lt;key&gt;
      </code>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <form action={rotate}><button style={button} disabled={rotating}>{enabled ? "Replace the key" : "Create a key"}</button></form>
        {enabled && <form action={turnOff}><button style={quiet} disabled={turningOff}>Turn off</button></form>}
      </div>
      <Status state={rotated ?? off} />
    </div>
  );
}

export function OriginsForm({ origins }: { origins: string[] }) {
  const [state, action, pending] = useActionState(saveOrigins, undefined);
  return (
    <form action={action} style={{ display: "grid", gap: 12 }}>
      <label style={label} htmlFor="origins">Your websites (one per line), so only they can embed the chat</label>
      <textarea id="origins" name="origins" rows={2} defaultValue={origins.join("\n")} style={{ ...input, resize: "vertical" }}
        placeholder="https://www.yourbusiness.com" />
      <div><button style={button} disabled={pending}>Save</button></div>
      <Status state={state} />
    </form>
  );
}

export function WebhookForm({ events }: { events: readonly string[] }) {
  const [state, action, pending] = useActionState(saveWebhook, undefined);
  return (
    <form action={action} style={{ display: "grid", gap: 8 }}>
      <label style={label} htmlFor="hook">Web address to send them to (your CRM, a Zapier "Catch Hook", Make)</label>
      <input id="hook" name="url" style={input} placeholder="https://hooks.zapier.com/hooks/catch/…" required />
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexWrap: "wrap", gap: "6px 14px" }}>
        <legend style={label}>What to send (tick none to send everything)</legend>
        {events.map((e) => (
          <label key={e} style={tick}>
            <input type="checkbox" name="events" value={e} /> {e.replace(/[._]/g, " ")}
          </label>
        ))}
      </fieldset>
      <div><button style={button} disabled={pending}>{pending ? "Checking…" : "Add it"}</button></div>
      <Status state={state} />
    </form>
  );
}

export function SpendForm({ sources, spend }: { sources: { key: string; label: string }[]; spend: Record<string, number> }) {
  const [state, action, pending] = useActionState(saveSpend, undefined);
  return (
    <form action={action} style={{ display: "grid", gap: 10 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
        {sources.map((s) => (
          <div key={s.key}>
            <label style={label} htmlFor={`spend-${s.key}`}>{s.label} (each month)</label>
            <input id={`spend-${s.key}`} name={`spend:${s.key}`} inputMode="decimal" defaultValue={spend[s.key] ?? ""} style={input} placeholder="0" />
          </div>
        ))}
      </div>
      <div><button style={button} disabled={pending}>Save</button></div>
      <Status state={state} />
    </form>
  );
}

export function CalendarPanel({ url }: { url: string | null }) {
  const [state, action, pending] = useActionState(newCalendarLink, undefined);
  return (
    <div>
      {url ? (
        <code style={code}>{url}</code>
      ) : (
        <p style={{ fontSize: 15, color: "var(--muted)", margin: 0 }}>No calendar link yet.</p>
      )}
      <form action={action} style={{ marginTop: 10 }}>
        <button style={url ? quiet : button} disabled={pending}>{url ? "Replace the link" : "Create a calendar link"}</button>
      </form>
      <Status state={state} />
    </div>
  );
}
