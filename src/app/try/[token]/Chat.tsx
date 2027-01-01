"use client";

import { useRef, useState } from "react";
import s from "../../_site/site.module.css";

type Line = { from: "you" | "ai" | "note"; text: string };

export function Chat({ token, business, agent, questions }: { token: string; business: string; agent: string; questions: string[] }) {
  const [lines, setLines] = useState<Line[]>([
    { from: "ai", text: `Hi, I'm ${agent}, an AI assistant answering as ${business} in this demo. What can I help with?` },
  ]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const session = useRef("");
  const field = useRef<HTMLInputElement>(null);

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    // Not crypto.randomUUID: that is missing when the page is opened over plain http on a phone.
    session.current ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    setBusy(true);
    setError("");
    setText("");
    setLines((l) => [...l, { from: "you", text: q }]);
    const undo = (why: string) => { setError(why); setText(q); setLines((l) => l.slice(0, -1)); };
    try {
      const res = await fetch("/api/try", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, sessionId: session.current, text: q }),
      });
      const data = await res.json();
      if (!res.ok) return undo(data.error);
      setLines((l) => [...l,
        ...(data.reply ? [{ from: "ai" as const, text: data.reply }] : []), ...(data.note ? [{ from: "note" as const, text: data.note }] : [])]);
    } catch {
      undo("We couldn't reach the server. Your question is still here: please try again.");
    } finally {
      setBusy(false);
      field.current?.focus({ preventScroll: true });
    }
  }

  return (
    <>
      <ul className={s.call} role="log" aria-label="Demo chat" style={{ margin: 0 }}>
        {lines.map((l, i) => (
          <li key={i} className={l.from === "ai" ? s.us : undefined}>
            <b>{l.from === "you" ? "You" : l.from === "ai" ? "AI" : "Demo note"}</b>
            <span style={{ whiteSpace: "pre-wrap", minWidth: 0, overflowWrap: "anywhere" }}>{l.text}</span>
          </li>
        ))}
      </ul>
      <p role="status" className={s.use} style={{ minHeight: "1.6em", margin: "8px 0" }}>{busy ? "The assistant is answering…" : ""}</p>
      <div role="group" aria-label="Suggested questions" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 18 }}>
        {questions.map((q) => (
          <button key={q} type="button" aria-disabled={busy} onClick={() => ask(q)}
            style={{ minHeight: 44, padding: "8px 14px", textAlign: "left", border: "1px solid #6c8083", borderRadius: 6, background: "#fff", color: "inherit" }}>{q}</button>
        ))}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); ask(text); }} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "end" }}>
        <div className={s.field} style={{ flex: "1 1 240px" }}>
          <label htmlFor="question">Your question</label>
          <input id="question" ref={field} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} autoComplete="off" />
        </div>
        <button className={s.cta} aria-disabled={busy} style={{ padding: "11px 22px" }}>Ask</button>
      </form>
      <p role="alert" className={s.fieldError} style={{ marginTop: 10 }}>{error}</p>
    </>
  );
}
