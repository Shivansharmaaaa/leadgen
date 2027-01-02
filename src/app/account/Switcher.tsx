"use client";

import { useEffect } from "react";
import { switchBusiness } from "./actions";

const inCookie = () => document.cookie.match(/(?:^|; )lg_business=([^;]*)/)?.[1] ?? "";

/**
 * Choosing another business, and noticing that another tab did. Every save
 * goes to the business chosen last, so a page left open on the old one is
 * frozen and left before it can be used. Not reloaded: browsers put what was
 * in the fields back, which would show one business's details in another's form.
 */
export function Switcher({ current, businesses }: { current: string; businesses: { slug: string; name: string }[] }) {
  useEffect(() => {
    const before = inCookie();
    const look = () => {
      if (document.hidden || inCookie() === before) return;
      // The click that brought this tab to the front must not land on a button.
      document.body.inert = true;
      location.replace("/dashboard");
    };
    for (const e of ["focus", "pageshow", "pointerdown"]) window.addEventListener(e, look, true);
    document.addEventListener("visibilitychange", look);
    return () => {
      for (const e of ["focus", "pageshow", "pointerdown"]) window.removeEventListener(e, look, true);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return (
    <form action={switchBusiness} style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0 }}>
      <select name="business" key={current} defaultValue={current} aria-label="Business"
        style={{ maxWidth: 220, padding: "6px 8px", fontSize: 13, borderRadius: 8, border: "1px solid var(--border)", background: "var(--panel)", color: "var(--text)" }}>
        {businesses.map((b) => <option key={b.slug} value={b.slug}>{b.name}</option>)}
      </select>
      <button style={{ padding: "6px 10px", fontSize: 13, borderRadius: 8, border: "1px solid var(--border)", background: "none", color: "var(--muted)", cursor: "pointer" }}>Switch</button>
    </form>
  );
}
