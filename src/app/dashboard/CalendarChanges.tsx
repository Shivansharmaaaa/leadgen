import Link from "next/link";
import type { CalendarFlag, CalendarStatus } from "@/server/integrations/calendar-sync";
import { calendarChangeDone } from "./actions";

/** What changed in the owner's Google Calendar that a customer may not know yet. */
export function CalendarChanges({ flags, status, tz }: { flags: CalendarFlag[]; status: CalendarStatus; tz: string }) {
  const say = (d: Date) => d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz });
  const what = (f: CalendarFlag) => {
    switch (f.flag) {
      case "moved": return `Moved from ${say(f.from)} to ${f.to ? say(f.to) : "a new time"}.${f.overlaps ? " It overlaps another booking." : ""} Tell them the new time.`;
      case "deleted": return `Deleted, so ${say(f.from)} is cancelled. Tell them it's off.`;
      case "all_day": return `Made an all-day event. The booking is still ${say(f.from)}.`;
      case "clash": return `Booked for ${say(f.from)}, which clashes with something in your calendar.`;
    }
  };
  const box: React.CSSProperties = { padding: "12px 16px", marginBottom: 24, borderRadius: "var(--radius)", fontSize: 14 };
  return (
    <>
      {status.state === "reconnect" && (
        <div role="alert" style={{ ...box, border: "1px solid var(--danger)", color: "var(--danger)" }}>
          Google Calendar is disconnected: bookings aren&apos;t reaching it.{" "}
          <Link href="/settings#google-calendar" style={{ color: "inherit" }}>Reconnect</Link>
        </div>
      )}
      {flags.length > 0 && (
        <div role="alert" style={{ ...box, border: "1px solid var(--warn)" }}>
          <strong>From your Google Calendar: these customers need a word</strong>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: "4px 0 10px" }}>We haven&apos;t told them, and reminders for a moved job wait until you have.</p>
          {flags.map((f) => (
            <form key={f.eventId} action={calendarChangeDone} style={{ display: "flex", gap: 12, alignItems: "center", padding: "6px 0" }}>
              <input type="hidden" name="eventId" value={f.eventId} />
              <span><strong>{f.contactName ?? "Customer"}</strong>{f.phone ? ` (${f.phone})` : ""}, {f.service}: {what(f)}</span>
              <button style={{ marginLeft: "auto", whiteSpace: "nowrap", background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 6, padding: "4px 10px", fontSize: 12, cursor: "pointer" }}>
                Done
              </button>
            </form>
          ))}
        </div>
      )}
    </>
  );
}
