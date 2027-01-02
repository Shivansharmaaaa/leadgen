import type { CSSProperties } from "react";

/** The form styles for components that style themselves inline. The same look as app.module.css. */
export const input: CSSProperties = {
  // 16px: iOS zooms the page when a smaller field is focused.
  width: "100%", minHeight: 44, padding: "9px 12px", fontSize: 16, fontFamily: "inherit", borderRadius: 0, border: "1px solid #7d7588", background: "#fff", color: "var(--text)",
};
export const label: CSSProperties = { fontSize: 15, fontWeight: 600, display: "block", marginBottom: 5 };
export const button: CSSProperties = {
  minHeight: 44, padding: "8px 18px", fontSize: 16, fontWeight: 700, borderRadius: 0, border: "2px solid var(--blue)", background: "var(--blue)", color: "#fff", cursor: "pointer",
};
export const quiet: CSSProperties = { ...button, background: "transparent", color: "var(--blue)" };
/** A button that reads as a link, still a thumb's height. */
export const textButton: CSSProperties = { minHeight: 44, padding: 0, border: 0, background: "none", color: "var(--blue)", fontSize: 15, textDecoration: "underline", cursor: "pointer" };
export const code: CSSProperties = { display: "block", padding: "12px 14px", background: "var(--panel-2)", fontSize: 14, lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word" };
export const hint: CSSProperties = { color: "var(--muted)", fontSize: 15, lineHeight: 1.5 };
export const tick: CSSProperties = { display: "flex", gap: 10, alignItems: "center", minHeight: 44, fontSize: 16 };
