import Link from "next/link";
import { COUNTRIES, TRADES } from "@/server/features/onboarding";
import { pageOperator } from "@/server/auth/viewer";
import { Wizard } from "./Wizard";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  await pageOperator("/setup");
  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "40px 20px 100px" }}>
      <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
      <h1 style={{ fontSize: 26, margin: "8px 0 4px" }}>Set up a business</h1>
      <p style={{ color: "var(--muted)", fontSize: 14, margin: "0 0 24px" }}>
        A few minutes, then you can talk to its assistant. Nothing is saved until the last step.
      </p>
      <Wizard
        countries={Object.entries(COUNTRIES).map(([code, c]) => ({ code, label: c.label, symbol: c.symbol, timezones: [...c.timezones] }))}
        trades={Object.entries(TRADES).map(([key, t]) => ({ key, label: t.label }))}
      />
    </main>
  );
}
