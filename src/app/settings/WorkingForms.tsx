"use client";

import { useState, useTransition } from "react";
import { WAYS, WAY_KEYS, type Way } from "@/server/core/ways";
import { saveAtOnce, saveNotOffered, saveWays, type ActionState } from "./actions";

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

type Saved = ActionState | (NonNullable<ActionState> & { field?: string });

/** Not a form action: React empties the fields after one, and what was typed has to stay when it is refused. */
function useSave(first: string, work: () => Promise<Saved>) {
  const [state, setState] = useState<Saved>();
  const [pending, start] = useTransition();
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    start(async () => {
      let r: Saved;
      try { r = await work(); } catch { r = { error: "That didn't go through. Check you're still signed in, then try again." }; }
      setState(r);
      if (r?.error) requestAnimationFrame(() => document.getElementById(at(r))?.focus());
    });
  };
  const at = (r: Saved) => (r && "field" in r && r.field) || first;
  const wrong = (id: string) => Boolean(state?.error) && at(state) === id;
  const field = (id: string) => ({ id, "aria-invalid": wrong(id), "aria-describedby": wrong(id) ? `${id}-error` : undefined });
  const problem = (id: string) => wrong(id) && <div id={`${id}-error`} role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 4 }}>{state!.error}</div>;
  const foot = (
    <>
      <button style={{ ...button, opacity: pending ? 0.6 : 1 }} disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      <div role="status" style={{ color: "var(--accent)", fontSize: 13, marginTop: state?.saved ? 8 : 0 }}>{state?.saved}</div>
    </>
  );
  return { onSubmit, field, problem, foot };
}

export function NotOfferedForm({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  const { onSubmit, field, problem, foot } = useSave("notOffered", () => saveNotOffered(text));
  return (
    <form noValidate onSubmit={onSubmit}>
      <label style={label} htmlFor="notOffered">What do people ask for that you don&apos;t do? Separate them with commas.</label>
      <textarea {...field("notOffered")} rows={2} style={{ ...input, resize: "vertical" }} value={text} onChange={(e) => setText(e.target.value)} />
      {problem("notOffered")}
      {foot}
    </form>
  );
}

export function AtOnceForm({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  const { onSubmit, field, problem, foot } = useSave("atOnce", () => saveAtOnce(text));
  return (
    <form noValidate onSubmit={onSubmit}>
      <label style={label} htmlFor="atOnce">How many customers can you see at the same time?</label>
      <input {...field("atOnce")} inputMode="numeric" placeholder="1" style={{ ...input, maxWidth: 132 }} value={text} onChange={(e) => setText(e.target.value)} />
      {problem("atOnce")}
      <p style={{ color: "var(--muted)", fontSize: 13, margin: "4px 0 0" }}>Count the people, bays, chairs or tables you can use at once. Blank means one.</p>
      {foot}
    </form>
  );
}

export function WaysForm({ initial, area: savedArea }: { initial: Way[]; area: string }) {
  const [ways, setWays] = useState(initial);
  const [area, setArea] = useState(savedArea);
  const { onSubmit, field, problem, foot } = useSave("ways", () => saveWays(ways, area));
  const { id, ...invalid } = field("ways");
  return (
    <form noValidate onSubmit={onSubmit}>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={label}>Do you go to customers, do they come to you, or is it online? Tick all that apply.</legend>
        {WAY_KEYS.map((w, n) => (
          <label key={w} style={{ display: "flex", gap: 8, padding: "6px 0", fontSize: 14 }}>
            <input type="checkbox" id={n ? undefined : id} {...invalid} checked={ways.includes(w)}
              onChange={(e) => setWays(e.target.checked ? [...ways, w] : ways.filter((x) => x !== w))} /> {WAYS[w].label}</label>
        ))}
        {problem("ways")}
      </fieldset>
      {ways.includes("travel") && (
        <div style={{ marginTop: 10 }}>
          <label style={label} htmlFor="serviceArea">Which towns or areas do you go to? Separate them with commas.</label>
          <textarea {...field("serviceArea")} rows={2} style={{ ...input, resize: "vertical" }} value={area} onChange={(e) => setArea(e.target.value)} />
          {problem("serviceArea")}
        </div>
      )}
      {foot}
    </form>
  );
}
