import type { Metadata } from "next";
import { AdminNav } from "@/app/admin/AdminNav";
import s from "@/app/admin/admin.module.css";
import { COUNTRIES, TRADES } from "@/server/features/onboarding";
import { DEMO_DAYS, listDemos, TURNS_PER_DEMO } from "@/server/features/demo-kit";
import { pageOperator } from "@/server/auth/owner";
import { Demos } from "./Demos";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Prospect demos | Leadgen", robots: { index: false } };

export default async function DemosPage() {
  await pageOperator("/demos");
  const app = (process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "");
  return (
    <div className={s.page}><AdminNav current="/demos" /><main className={s.narrow}>
      <h1>Prospect demos</h1>
      <p style={{ color: "var(--muted)", fontSize: 14, margin: "0 0 24px" }}>
        A private page where one business can chat with the assistant answering as them. Links work for {DEMO_DAYS} days
        and {TURNS_PER_DEMO} questions. This page sends nothing, and a demo can&apos;t book, text, email or alert anyone.
      </p>
      <Demos
        app={app} demos={await listDemos()} maxTurns={TURNS_PER_DEMO}
        countries={Object.entries(COUNTRIES).map(([code, c]) => ({ code, label: c.label, symbol: c.symbol, timezones: [...c.timezones] }))}
        trades={Object.entries(TRADES).map(([key, t]) => ({ key, label: t.label }))}
      />
    </main></div>
  );
}
