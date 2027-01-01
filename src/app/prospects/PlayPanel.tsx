"use client";

import { useState } from "react";

export type PlayOption = { id: string; name: string; steps: string[]; draft: string; lawful: string; source: string };

/**
 * The suggested approach, with its steps and a draft to edit and copy. The
 * choice is submitted with the outcome, so the system learns from what was
 * really used. Copying is all it does: there is no send.
 */
export function PlayPanel({ options, suggested, reason }: { options: PlayOption[]; suggested: string; reason: string }) {
  const [id, setId] = useState(suggested);
  const play = options.find((o) => o.id === id) ?? options[0];
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState("");
  const draft = edits[play.id] ?? play.draft;

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied("Copied.");
    } catch {
      setCopied("Couldn't copy. Select the text and copy it yourself.");
    }
  }

  return (
    <div style={{ margin: "12px 0", padding: "12px 14px", background: "var(--panel-2)", borderRadius: 8 }}>
      <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--muted)" }}>
        Approach {play.id === suggested ? "(suggested)" : "(your choice)"}
        <select name="play" value={play.id} onChange={(e) => { setId(e.target.value); setCopied(""); }}
          style={{ width: "100%", minHeight: 40, padding: "0 10px", fontSize: 16, color: "var(--text)", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 8 }}>
          {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>
      {play.id === suggested && <p style={small}>{reason}</p>}
      <details style={{ marginTop: 4 }}>
        <summary style={{ cursor: "pointer", fontSize: 13, padding: "8px 0" }}>Steps and draft</summary>
        <ol style={{ margin: "4px 0 10px", paddingLeft: 20, lineHeight: 1.5 }}>{play.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        <p style={small}>{play.lawful}</p>
        {/* No name, so the text stays in the browser when an outcome is saved. */}
        <textarea aria-label="Draft to edit" value={draft} rows={12} onChange={(e) => { setEdits({ ...edits, [play.id]: e.target.value }); setCopied(""); }}
          style={{ width: "100%", marginTop: 8, padding: 10, font: "inherit", fontSize: 16, lineHeight: 1.45, color: "var(--text)", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 8 }} />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginTop: 8 }}>
          <button type="button" onClick={copy} style={{ minHeight: 40, padding: "0 16px", fontSize: 13, borderRadius: 20, background: "transparent", color: "var(--accent)", border: "1px solid var(--accent)" }}>Copy draft</button>
          <span role="status" style={{ fontSize: 13, color: "var(--muted)" }}>{copied}</span>
          <a href={play.source} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13, color: "var(--accent)" }}>Where this idea comes from</a>
        </div>
      </details>
    </div>
  );
}

const small: React.CSSProperties = { color: "var(--muted)", fontSize: 13, margin: "8px 0 0" };
