"use client";

import { useActionState } from "react";
import { managePaying, startPaying } from "./actions";

const button: React.CSSProperties = { padding: "10px 16px", fontSize: 15, fontWeight: 600, borderRadius: 8, border: 0, background: "var(--accent)", color: "#fff", cursor: "pointer" };
const Problem = ({ text }: { text?: string }) => <p role="alert" style={{ color: "var(--danger)", fontSize: 13, margin: text ? "10px 0 0" : 0 }}>{text}</p>;

export function StartButton({ amount, quantity, trialDays, label }: { amount: number; quantity: number; trialDays: number; label: string }) {
  const [state, action, pending] = useActionState(startPaying, undefined);
  return (
    <form action={action}>
      <input type="hidden" name="amount" value={amount} /><input type="hidden" name="quantity" value={quantity} /><input type="hidden" name="trialDays" value={trialDays} />
      <button style={button} disabled={pending}>{pending ? "Opening Stripe…" : label}</button>
      <Problem text={state?.error} />
    </form>
  );
}

export function ManageButton({ label }: { label: string }) {
  const [state, action, pending] = useActionState(managePaying, undefined);
  return (
    <form action={action}>
      <button style={button} disabled={pending}>{pending ? "Opening Stripe…" : label}</button>
      <Problem text={state?.error} />
    </form>
  );
}
