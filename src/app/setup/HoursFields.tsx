"use client";

import type { BusinessHours } from "@/server/db";
import { pastMidnight } from "@/server/core/ways";

/** The week's openings, for /setup and /settings. */

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WEEK = [1, 2, 3, 4, 5, 6, 0];
export const HOURS_HINT = "The assistant only offers times inside these hours. Use “Add a break” if you close for part of the day. " +
  "If you close after midnight, just enter the closing time, like 18:00 to 02:00.";

const input: React.CSSProperties = {
  // 16px: iOS zooms the page when a smaller field is focused.
  padding: "9px 6px", fontSize: 16, borderRadius: 8, border: "1px solid var(--border)",
  background: "var(--panel-2)", color: "var(--text)", width: 132,
};
const link: React.CSSProperties = { background: "none", border: 0, color: "var(--muted)", fontSize: 13, padding: "8px 0", textDecoration: "underline", cursor: "pointer" };

/** "08:00 to 17:00" becomes two openings around lunch. Anything lunch doesn't fall inside gets an empty second one to fill in. */
function addBreak(hours: BusinessHours[], i: number): BusinessHours[] {
  const h = hours[i];
  const lunch = !pastMidnight(h) && h.open <= "11:00" && h.close >= "14:00";
  const [before, after] = lunch ? [{ ...h, close: "12:00" }, { ...h, open: "13:00" }] : [h, { ...h, open: "", close: "" }];
  return [...hours.slice(0, i), before, after, ...hours.slice(i + 1)];
}

export function HoursFields({ hours, errors, onChange, onRemove, id = "" }: {
  hours: BusinessHours[];
  /** Keyed "hours.2" for a day, or "hours" for the week. */
  errors: Record<string, string>;
  onChange: (hours: BusinessHours[]) => void;
  onRemove?: () => void;
  /** Goes before each id, when a page shows more than one week. */
  id?: string;
}) {
  const problem = (key: string) => errors[key] && <div id={`${id}${key}-error`} role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 4 }}>{errors[key]}</div>;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {WEEK.map((day) => {
        const key = `hours.${day}`;
        const open = hours.flatMap((h, i) => (h.day === day ? [{ ...h, i }] : []));
        const time = (h: (typeof open)[number], n: number, end: "open" | "close") => (
          <input id={`${id}${key}.${n}.${end}`} type="time" style={input} aria-invalid={Boolean(errors[key])} aria-describedby={errors[key] ? `${id}${key}-error` : undefined}
            aria-label={`${DAYS[day]} ${end === "open" ? "opens" : "closes"}${open.length > 1 ? `, opening ${n + 1} of ${open.length}` : ""}`}
            value={h[end]} onChange={(e) => onChange(hours.map((x, j) => (j === h.i ? { ...x, [end]: e.target.value } : x)))} />
        );
        return (
          <div key={day}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-start", minHeight: 42 }}>
              <label style={{ display: "flex", gap: 8, alignItems: "center", width: 120, minHeight: 42, fontSize: 14 }}>
                <input type="checkbox" checked={open.length > 0}
                  onChange={(e) => onChange(e.target.checked ? [...hours, { day, open: "08:00", close: "17:00" }] : hours.filter((x) => x.day !== day))} />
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
                        onClick={() => { onRemove?.(); onChange(hours.filter((_, j) => j !== h.i)); }}>Remove</button>}
                    </div>
                  ))}
                  {open.length < 4 && <button type="button" style={{ ...link, justifySelf: "start" }} aria-label={`Add a break on ${DAYS[day]}`}
                    onClick={() => onChange(addBreak(hours, open.at(-1)!.i))}>Add a break</button>}
                </div>
              ) : <span style={{ color: "var(--muted)", fontSize: 13, lineHeight: "42px" }}>Closed</span>}
            </div>
            {problem(key)}
          </div>
        );
      })}
      {problem("hours")}
    </div>
  );
}
