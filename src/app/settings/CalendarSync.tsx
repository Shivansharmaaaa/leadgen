import type { CalendarStatus, ConnectResult } from "@/server/integrations/calendar-sync";
import type { ProviderId } from "@/server/integrations/calendar-provider";
import { connectCalendar, disconnectOwnCalendar } from "./actions";

const NAME: Record<ProviderId, string> = { google: "Google Calendar", outlook: "Outlook Calendar" };

const button: React.CSSProperties = {
  padding: "8px 14px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: 0,
  background: "var(--accent)", color: "#fff", cursor: "pointer",
};
const quiet: React.CSSProperties = { ...button, background: "transparent", color: "var(--muted)", border: "1px solid var(--border)" };
const line: React.CSSProperties = { fontSize: 14, margin: "0 0 12px" };

const RESULT: Record<Exclude<ConnectResult, "connected"> | "left_google" | "left_outlook", string> = {
  not_set_up: "That calendar isn't set up on this server yet.",
  expired: "That took too long or was started in another browser. Try connecting again.",
  declined: "You didn't give access, so nothing was connected.",
  not_ticked: "The calendar permission was left unticked. Connect again and tick it.",
  no_calendar: "That Microsoft account has no Outlook calendar. Connect with the account you use for email.",
  failed: "The connection didn't complete. Try again in a minute.",
  left_google: "Disconnected here, but Google couldn't be told. Remove the access at myaccount.google.com/permissions.",
  left_outlook: "Disconnected, and our access is deleted. Microsoft still lists this app in your Microsoft account, under the apps you gave access to. You can remove it there.",
};

export function CalendarSync({ status, result, tz }: { status: CalendarStatus; result?: string; tz: string }) {
  const message = result && Object.hasOwn(RESULT, result) ? RESULT[result as keyof typeof RESULT] : null;
  const synced = status.lastSyncedAt?.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: tz });
  const connect = (id: ProviderId, label: string) => (
    <form key={id} action={connectCalendar}><input type="hidden" name="provider" value={id} /><button style={button}>{label}</button></form>
  );
  const disconnect = <form action={disconnectOwnCalendar}><button style={quiet}>Disconnect</button></form>;

  return (
    <div>
      {message && <p role="status" style={{ ...line, color: "var(--warn)" }}>{message}</p>}
      {status.state === "not_set_up" && (
        <p style={{ ...line, color: "var(--muted)", margin: 0 }}>
          {status.provider ? NAME[status.provider] : "Connecting a calendar"} isn&apos;t set up on this server yet. Whoever runs it needs to add the Google or Microsoft keys; the README says how.
        </p>
      )}
      {status.state === "disconnected" && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{status.available.map((id) => connect(id, `Connect ${NAME[id]}`))}</div>
          {status.available.includes("outlook") && (
            <p style={{ fontSize: 12, color: "var(--muted)", margin: "8px 0 0" }}>
              Microsoft will say we can change all your calendars, as it offers nothing narrower. We only use your main one.
            </p>
          )}
        </>
      )}
      {status.state === "reconnect" && status.provider && (
        <>
          <p role="alert" style={{ ...line, color: "var(--danger)" }}>
            {status.label} no longer lets us into {status.name ?? "your calendar"}, so new bookings aren&apos;t reaching it and new events there aren&apos;t
            blocking times. {synced ? `It last synced ${synced}. ` : ""}Connect again to carry on.
          </p>
          <div style={{ display: "flex", gap: 8 }}>{connect(status.provider, "Reconnect")}{disconnect}</div>
        </>
      )}
      {status.state === "connected" && (
        <>
          <p style={line}>
            Connected to {status.label}{status.name ? <>, <strong>{status.name}</strong></> : ""}.{" "}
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
