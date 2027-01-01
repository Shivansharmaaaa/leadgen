"use client";

export function PrintButton() {
  return (
    <button onClick={() => window.print()} style={{ background: "none", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 8, padding: "6px 12px", fontSize: 13 }}>
      Print or save as PDF
    </button>
  );
}
