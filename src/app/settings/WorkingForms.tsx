"use client";

import { useRef, useState, useTransition } from "react";
import { WAYS, WAY_KEYS, type Way } from "@/server/core/ways";
import type { Place } from "@/server/settings";
import { AddressFields } from "../setup/AddressFields";
import { HOURS_HINT, HoursFields } from "../setup/HoursFields";
import { saveAddress, saveAtOnce, saveNotOffered, saveOpeningHours, saveWays, type FormState } from "./actions";

const input: React.CSSProperties = {
  // 16px: iOS zooms the page when a smaller field is focused.
  padding: "9px 10px", fontSize: 16, borderRadius: 8, border: "1px solid var(--border)",
  background: "var(--panel-2)", color: "var(--text)", width: "100%",
};
const label: React.CSSProperties = { fontSize: 13, color: "var(--muted)", display: "block", marginBottom: 4 };
const button: React.CSSProperties = {
  padding: "10px 16px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: 0,
  background: "var(--accent)", color: "#0b0d10", cursor: "pointer", marginTop: 10,
};
const tick: React.CSSProperties = { display: "flex", gap: 8, alignItems: "flex-start", padding: "6px 0", fontSize: 14 };

/** Not a form action: React empties the fields after one, and what was typed has to stay when it is refused. */
function useSave(first: string, work: () => Promise<FormState>) {
  const [state, setState] = useState<FormState>();
  const [pending, start] = useTransition();
  const errors: Record<string, string> = !state ? {} : "errors" in state ? state.errors : state.error ? { [first]: state.error } : {};
  const form = useRef<HTMLFormElement>(null);
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    start(async () => {
      let r: FormState;
      try { r = await work(); } catch { r = { error: "That didn't go through. Check you're still signed in, then try again." }; }
      setState(r);
      if (!r?.saved) requestAnimationFrame(() => form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
    });
  };
  const field = (id: string) => ({ id, "aria-invalid": Boolean(errors[id]), "aria-describedby": errors[id] ? `${id}-error` : undefined });
  const problem = (id: string) => errors[id] && <div id={`${id}-error`} role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 4 }}>{errors[id]}</div>;
  const foot = (
    <>
      <button style={{ ...button, opacity: pending ? 0.6 : 1 }} disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      <div role="status" style={{ color: "var(--accent)", fontSize: 13, marginTop: state?.saved ? 8 : 0 }}>{state?.saved}</div>
    </>
  );
  return { onSubmit, form, errors, field, problem, foot, clear: () => setState(undefined) };
}

export function NotOfferedForm({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  const { onSubmit, form, field, problem, foot } = useSave("notOffered", () => saveNotOffered(text));
  return (
    <form ref={form} noValidate onSubmit={onSubmit}>
      <label style={label} htmlFor="notOffered">What do people ask for that you don&apos;t do? Separate them with commas.</label>
      <textarea {...field("notOffered")} rows={2} style={{ ...input, resize: "vertical" }} value={text} onChange={(e) => setText(e.target.value)} />
      {problem("notOffered")}
      {foot}
    </form>
  );
}

export function AtOnceForm({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  const { onSubmit, form, field, problem, foot } = useSave("atOnce", () => saveAtOnce(text));
  return (
    <form ref={form} noValidate onSubmit={onSubmit}>
      <label style={label} htmlFor="atOnce">How many customers can you see at the same time?</label>
      <input {...field("atOnce")} inputMode="numeric" placeholder="1" style={{ ...input, maxWidth: 132 }} value={text} onChange={(e) => setText(e.target.value)} />
      {problem("atOnce")}
      <p style={{ color: "var(--muted)", fontSize: 13, margin: "4px 0 0" }}>Count the people, bays, chairs or tables you can use at once. Blank means one.</p>
      {foot}
    </form>
  );
}

export function WaysForm({ initial, places }: { initial: Way[]; places: Place[] }) {
  const [ways, setWays] = useState(initial);
  const [areas, setAreas] = useState(Object.fromEntries(places.map((p) => [p.id, p.serviceArea])));
  const [share, setShare] = useState(false);
  const { onSubmit, form, field, problem, foot } = useSave("ways", () => saveWays(ways, areas, share));
  const { id, ...invalid } = field("ways");
  const street = places.find((p) => p.address.street)?.address.street;
  return (
    <form ref={form} noValidate onSubmit={onSubmit}>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={label}>Do you go to customers, do they come to you, or is it online? Tick all that apply.</legend>
        {WAY_KEYS.map((w, n) => (
          <label key={w} style={tick}>
            <input type="checkbox" id={n ? undefined : id} {...invalid} checked={ways.includes(w)}
              onChange={(e) => { setShare(false); setWays(e.target.checked ? [...ways, w] : ways.filter((x) => x !== w)); }} /> {WAYS[w].label}</label>
        ))}
        {problem("ways")}
      </fieldset>
      {ways.includes("travel") && places.map((p) => (
        <div key={p.id} style={{ marginTop: 10 }}>
          <label style={label} htmlFor={`serviceArea.${p.id}`}>Which towns or areas do you go to{places.length > 1 ? ` from ${p.name}` : ""}? Separate them with commas.</label>
          <textarea {...field(`serviceArea.${p.id}`)} rows={2} style={{ ...input, resize: "vertical" }} value={areas[p.id] ?? ""} onChange={(e) => setAreas({ ...areas, [p.id]: e.target.value })} />
          {problem(`serviceArea.${p.id}`)}
        </div>
      ))}
      {street && ways.length > 0 && !ways.includes("visit") && (!initial.length || initial.includes("visit")) && (
        <div style={{ marginTop: 10 }}>
          <label style={tick}><input {...field("share")} type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
            <span>The assistant may go on giving &ldquo;{street}&rdquo; to anyone who asks. It isn&apos;t a home address I want kept private.</span></label>
          {problem("share")}
        </div>
      )}
      {foot}
    </form>
  );
}

export function AddressForm({ place, ways, country }: { place: Place; ways: Way[]; country: string }) {
  const [address, setAddress] = useState(place.address);
  const [share, setShare] = useState(false);
  const at = `address-${place.id}`;
  const { onSubmit, form, errors, foot } = useSave("street", () => saveAddress(place.id, address, share));
  return (
    <form ref={form} noValidate onSubmit={onSubmit}>
      <AddressFields id={at} value={address} country={country} onChange={(a) => { setShare(false); setAddress(a); }}
        errors={Object.fromEntries(Object.entries(errors).map(([k, v]) => [`${at}.${k}`, v]))} />
      {address.street.trim() && ways.length > 0 && !ways.includes("visit") && (
        <div style={{ marginTop: 6 }}>
          <label style={tick}><input id={`${at}.share`} type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)}
            aria-invalid={Boolean(errors.share)} aria-describedby={errors.share ? `${at}.share-error` : undefined} />
            <span>Customers don&apos;t come to this address. The assistant may still give it to anyone who asks.</span></label>
          {errors.share && <div id={`${at}.share-error`} role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{errors.share}</div>}
        </div>
      )}
      {foot}
    </form>
  );
}

export function HoursForm({ place }: { place: Place }) {
  const [hours, setHours] = useState(place.hours);
  // What this change started from, so it can't undo one made in another tab.
  const [was, setWas] = useState(place.hours);
  const [outside, setOutside] = useState("");
  const { onSubmit, form, errors, foot, clear } = useSave("hours", async () => {
    setOutside("");
    const r = await saveOpeningHours(place.id, hours, was);
    if (!r.ok) return r;
    setHours(r.hours);
    setWas(r.hours);
    if (r.outside) {
      setOutside(r.outside.count === 1
        ? `1 upcoming booking is outside these hours: ${r.outside.first}. It is still booked, so contact the customer if it needs to move.`
        : `${r.outside.count} upcoming bookings are outside these hours. The first is ${r.outside.first}. They are still booked, so contact the customers if any need to move.`);
    }
    return { saved: "Saved. The assistant offers times inside these hours from now on." };
  });
  return (
    <form ref={form} noValidate onSubmit={onSubmit}>
      <p style={{ color: "var(--muted)", fontSize: 13, margin: "0 0 14px" }}>{HOURS_HINT}</p>
      <HoursFields id={`${place.id}-`} hours={hours} errors={errors} onRemove={clear} onChange={setHours} />
      {foot}
      <div role="status" style={{ color: "var(--warn)", fontSize: 14, marginTop: outside ? 6 : 0 }}>{outside}</div>
    </form>
  );
}
