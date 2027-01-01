import type { CalendarStatus, ConnectResult } from "@/server/integrations/calendar-sync";
import { connectGoogleCalendar, disconnectGoogleCalendar } from "./actions";

const button: React.CSSProperties = {
  padding: "8px 14px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: 0,
  background: "var(--accent)", color: "#fff", cursor: "pointer",
};
const quiet: React.CSSProperties = { ...button, background: "transparent", color: "var(--muted)", border: "1px solid var(--border)" };
const line: React.CSSProperties = { fontSize: 14, margin: "0 0 12px" };

const RESULT: Record<Exclude<ConnectResult, "connected"> | "still_allowed", string> = {
  not_set_up: "Google Calendar isn't set up on this server yet.",
  expired: "That took too long or was started in another browser. Try connecting again.",
  declined: "You didn't give access, so nothing was connected.",
  not_ticked: "The calendar permission was left unticked. Connect again and tick it.",
  failed: "Google didn't complete the connection. Try again in a minute.",
  still_allowed: "Disconnected here, but Google couldn't be told. Remove the access at myaccount.google.com/permissions.",
};

export function GoogleCalendar({ status, result, tz }: { status: CalendarStatus; result?: string; tz: string }) {
  const message = result && Object.hasOwn(RESULT, result) ? RESULT[result as keyof typeof RESULT] : null;
  const synced = status.lastSyncedAt?.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: tz });
  const connect = (label: string) => <form action={connectGoogleCalendar}><button style={button}>{label}</button></form>;
  const disconnect = <form action={disconnectGoogleCalendar}><button style={quiet}>Disconnect</button></form>;

  return (
    <div>
      {message && <p role="status" style={{ ...line, color: "var(--warn)" }}>{message}</p>}
      {status.state === "not_set_up" && (
        <p style={{ ...line, color: "var(--muted)", margin: 0 }}>
          Google Calendar isn&apos;t set up on this server yet. Whoever runs it needs to add the Google keys; the README says how.
        </p>
      )}
      {status.state === "disconnected" && connect("Connect Google Calendar")}
      {status.state === "reconnect" && (
        <>
          <p role="alert" style={{ ...line, color: "var(--danger)" }}>
            Google no longer lets us into {status.name ?? "your calendar"}, so new bookings aren&apos;t reaching it and new events there aren&apos;t
            blocking times. {synced ? `It last synced ${synced}. ` : ""}Connect again to carry on.
          </p>
          <div style={{ display: "flex", gap: 8 }}>{connect("Reconnect")}{disconnect}</div>
        </>
      )}
      {status.state === "connected" && (
        <>
          <p style={line}>
            Connected to <strong>{status.name ?? "your calendar"}</strong>.{" "}
            <span style={{ color: "var(--muted)" }}>{synced ? `Last synced ${synced}.` : "First sync on its way."}</span>
          </p>
          {status.problem && <p role="status" style={{ ...line, color: "var(--warn)" }}>{status.problem}</p>}
          {disconnect}
          <p style={{ fontSize: 12, color: "var(--muted)", margin: "8px 0 0" }}>Bookings already in your calendar stay there if you disconnect.</p>
        </>
      )}
    </div>
  );
}
