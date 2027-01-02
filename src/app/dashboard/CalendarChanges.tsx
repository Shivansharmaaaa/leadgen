import Link from "next/link";
import type { CalendarFlag, CalendarStatus } from "@/server/integrations/calendar-sync";
import { calendarChangeDone } from "./actions";
import s from "../_app/app.module.css";

/** What changed in the owner's calendar that a customer may not know yet. */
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
  return (
    <>
      {status.state === "reconnect" && (
        <div role="alert" className={`${s.notice} ${s.bad}`}>
          {status.label} is disconnected: bookings aren&apos;t reaching it.{" "}
          <Link href="/settings#calendar">Reconnect</Link>
        </div>
      )}
      {flags.length > 0 && (
        <div role="alert" className={s.notice}>
          <strong>From your {status.label}: these customers need a word</strong>
          <p className={s.hint}>We haven&apos;t told them, and reminders for a moved booking wait until you have.</p>
          {flags.map((f) => (
            <form key={f.eventId} action={calendarChangeDone} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", padding: "6px 0" }}>
              <input type="hidden" name="eventId" value={f.eventId} />
              <span><strong>{f.contactName ?? "Customer"}</strong>{f.phone ? ` (${f.phone})` : ""}, {f.service}: {what(f)}</span>
              <button className={s.quiet} style={{ marginLeft: "auto" }}>
                Done
              </button>
            </form>
          ))}
        </div>
      )}
    </>
  );
}
