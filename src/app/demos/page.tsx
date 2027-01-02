import type { Metadata } from "next";
import Link from "next/link";
import { COUNTRIES, TRADES } from "@/server/features/onboarding";
import { DEMO_DAYS, listDemos, TURNS_PER_DEMO } from "@/server/features/demo-kit";
import { pageOperator } from "@/server/auth/viewer";
import { Demos } from "./Demos";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Prospect demos | Leadgen", robots: { index: false } };

export default async function DemosPage() {
  await pageOperator("/demos");
  const app = (process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "");
  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "40px 20px 100px" }}>
      <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
      <h1 style={{ fontSize: 26, margin: "8px 0 4px" }}>Prospect demos</h1>
      <p style={{ color: "var(--muted)", fontSize: 14, margin: "0 0 24px" }}>
        A private page where one business can chat with the assistant answering as them. Links work for {DEMO_DAYS} days
        and {TURNS_PER_DEMO} questions. This page sends nothing, and a demo can&apos;t book, text, email or alert anyone.
      </p>
      <Demos
        app={app} demos={await listDemos()} maxTurns={TURNS_PER_DEMO}
        countries={Object.entries(COUNTRIES).map(([code, c]) => ({ code, label: c.label, symbol: c.symbol, timezones: [...c.timezones] }))}
        trades={Object.entries(TRADES).map(([key, t]) => ({ key, label: t.label }))}
      />
    </main>
  );
}
