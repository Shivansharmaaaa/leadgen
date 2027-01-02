"use client";

import { STREET_WARNING, type Address } from "@/server/core/ways";

/** The address customers come to, for /setup and /settings. */

const input: React.CSSProperties = {
  // 16px: iOS zooms the page when a smaller field is focused.
  padding: "9px 10px", fontSize: 16, borderRadius: 8, border: "1px solid var(--border)",
  background: "var(--panel-2)", color: "var(--text)", width: "100%",
};
const label: React.CSSProperties = { fontSize: 13, color: "var(--muted)", display: "block", marginBottom: 4 };

const WORDS: Record<string, [region: string, postcode: string]> = {
  US: ["State", "ZIP code"], CA: ["Province", "Postal code"], GB: ["County (optional)", "Postcode"],
};

export function AddressFields({ id, value, country, errors, onChange }: {
  id: string; value: Address; country: string; errors: Record<string, string>; onChange: (a: Address) => void;
}) {
  const [region, postcode] = WORDS[country] ?? WORDS.GB;
  const field = (key: keyof Address, name: string, hint?: boolean) => {
    const at = `${id}.${key}`;
    return (
      <div>
        <label style={label} htmlFor={at}>{name}</label>
        <input id={at} style={input} value={value[key]} onChange={(e) => onChange({ ...value, [key]: e.target.value })} aria-invalid={Boolean(errors[at])}
          aria-describedby={[errors[at] && `${at}-error`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined} />
        {errors[at] && <div id={`${at}-error`} role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 4 }}>{errors[at]}</div>}
      </div>
    );
  };
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
        {field("street", "Street address (optional)", true)}
        {field("city", "Town or city")}
        {field("region", region)}
        {field("postcode", postcode, true)}
      </div>
      <p id={`${id}-hint`} style={{ color: "var(--warn)", fontSize: 13, margin: "8px 0 0" }}>{STREET_WARNING}</p>
    </>
  );
}
