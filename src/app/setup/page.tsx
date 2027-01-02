import { AdminNav } from "@/app/admin/AdminNav";
import s from "@/app/admin/admin.module.css";
import { operatorPage } from "@/server/auth/owner";
import { COUNTRIES, TRADES } from "@/server/features/onboarding";
import { Wizard } from "./Wizard";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  await operatorPage("/setup");
  return (
    <div className={s.page}><AdminNav current="/setup" /><main className={s.narrow}>
      <h1>Set up a business</h1>
      <p style={{ color: "var(--muted)", fontSize: 14, margin: "0 0 24px" }}>
        A few minutes, then you can talk to its assistant. Nothing is saved until the last step.
      </p>
      <Wizard
        countries={Object.entries(COUNTRIES).map(([code, c]) => ({ code, label: c.label, symbol: c.symbol, timezones: [...c.timezones] }))}
        trades={Object.entries(TRADES).map(([key, t]) => ({ key, label: t.label }))}
      />
    </main></div>
  );
}
