"use client";

import { useActionState } from "react";
import { cancelInvitation, invitePerson, newPassword, removePerson, type ActionState } from "./actions";
import { button, code, input, label, textButton as quiet } from "../_app/styles";

type Role = "owner" | "staff" | null;
const ROLE = { owner: "Owner", staff: "Staff" };

function Said({ state }: { state: ActionState }) {
  return (
    <div role="status" style={{ fontSize: 15 }}>
      {state?.error && <p style={{ color: "var(--danger)", margin: "6px 0 0" }}>{state.error}</p>}
      {state?.saved && <p style={{ color: "var(--accent)", margin: "6px 0 0" }}>{state.saved}</p>}
      {state?.reveal && <code style={code}>{state.reveal}</code>}
    </div>
  );
}

function Person({ p, me, canReset }: { p: { id: string; email: string; role: Role }; me: string | null; canReset: boolean }) {
  const [removed, remove, removing] = useActionState(removePerson, undefined);
  const [link, makeLink, making] = useActionState(newPassword, undefined);
  return (
    <li style={{ padding: "10px 0", borderTop: "1px solid var(--border)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "baseline", fontSize: 15 }}>
        <strong style={{ overflowWrap: "anywhere", minWidth: 0 }}>{p.email}</strong>
        <span style={{ color: "var(--muted)", fontSize: 15 }}>{p.role && ROLE[p.role]}{p.id === me ? ", you" : ""}</span>
        <form action={remove} onSubmit={(e) => { if (!confirm(p.id === me ? "Remove yourself? You'll lose access to this business now." : `Stop ${p.email} signing in to this business?`)) e.preventDefault(); }}>
          <input type="hidden" name="id" value={p.id} />
          <button style={quiet} disabled={removing} aria-label={`Remove ${p.email}`}>Remove</button>
        </form>
        {canReset && <form action={makeLink}><input type="hidden" name="id" value={p.id} />
          <button style={quiet} disabled={making} aria-label={`New password link for ${p.email}`}>New password link</button></form>}
      </div>
      <Said state={removed} /><Said state={link} />
    </li>
  );
}

export function People({ people, waiting, me, canReset }: {
  people: { id: string; email: string; role: Role }[]; waiting: { id: string; email: string; role: Role }[]; me: string | null; canReset: boolean;
}) {
  const [state, action, pending] = useActionState(invitePerson, undefined);
  return (
    <>
      <ul style={{ listStyle: "none", margin: "0 0 16px", padding: 0 }}>
        {people.map((p) => <Person key={p.id} p={p} me={me} canReset={canReset} />)}
        {waiting.map((w) => (
          <li key={w.id} style={{ padding: "10px 0", borderTop: "1px solid var(--border)", display: "flex", flexWrap: "wrap", gap: 12, alignItems: "baseline", fontSize: 15 }}>
            <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>{w.email}</span>
            <span style={{ color: "var(--muted)", fontSize: 15 }}>{w.role && ROLE[w.role]}, invited</span>
            <form action={cancelInvitation}><input type="hidden" name="id" value={w.id} /><button style={quiet} aria-label={`Cancel the invitation for ${w.email}`}>Cancel</button></form>
          </li>
        ))}
      </ul>
      <form action={action} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10, alignItems: "end" }}>
        <label style={label}>Email<input name="email" type="email" required style={input} /></label>
        <label style={label}>What they can do
          <select name="role" defaultValue="staff" style={input}>
            <option value="staff">Staff: dashboard, inbox and results</option>
            <option value="owner">Owner: everything, including these settings</option>
          </select></label>
        <div><button disabled={pending} style={button}>{pending ? "…" : "Make a link"}</button></div>
      </form>
      <Said state={state} />
    </>
  );
}
