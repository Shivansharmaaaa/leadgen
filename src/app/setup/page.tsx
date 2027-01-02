import { AdminNav } from "@/app/admin/AdminNav";
import s from "@/app/admin/admin.module.css";
import { COUNTRIES, TRADES } from "@/server/features/onboarding";
import { pageOperator } from "@/server/auth/owner";
import { Wizard } from "./Wizard";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  await pageOperator("/setup");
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
