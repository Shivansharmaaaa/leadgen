"use client";

import { useActionState } from "react";
import { launchCampaign } from "./actions";
import { button, input } from "../_app/styles";

/** Starts a reactivation campaign: a random ~15% are held back to prove it works. */
export function CampaignButton({ contactable, timeZone }: { contactable: number; timeZone: string }) {
  const [state, action, pending] = useActionState(launchCampaign, undefined);
  const r = state?.report;
  return (
    <form action={action} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 16 }}>
      <label style={{ fontSize: 15, color: "var(--muted)" }}>
        Text the top{" "}
        <input name="limit" type="number" min={1} max={200} defaultValue={Math.min(25, Math.max(1, contactable))}
               style={{ ...input, width: 84 }} />
        {" "}who agreed to hear from you
      </label>
      <button disabled={pending || contactable === 0} style={{ ...button, opacity: pending || contactable === 0 ? 0.5 : 1 }}>{pending ? "Starting…" : "Start texting them"}</button>
      {state?.error && <span style={{ color: "var(--danger)", fontSize: 15 }}>{state.error}</span>}
      {r && (
        <span role="status" style={{ fontSize: 15, color: "var(--accent)" }}>
          {r.treatment} will be messaged{r.firstSendAt ? ` from ${new Date(r.firstSendAt).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" })}` : ""},
          {" "}{r.holdout} left out at random, to see what the messages add{r.alreadyInCampaign ? `, ${r.alreadyInCampaign} already in today's campaign` : ""}.
          {r.skipped.length ? ` Skipped: ${r.skipped.map((s) => `${s.count} (${s.reason})`).join(", ")}.` : ""}
        </span>
      )}
    </form>
  );
}
