import type { Metadata } from "next";
import { MIN_PASSWORD, readInvite } from "@/server/auth/accounts";
import { JoinForm } from "./JoinForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in | Leadgen", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await readInvite(token);
  return (
    <main style={{ maxWidth: 380, margin: "0 auto", padding: "96px 24px", overflowWrap: "anywhere" }}>
      {!inv ? (
        <>
          <h1 style={{ fontSize: 24, margin: "0 0 6px" }}>This link doesn&apos;t work</h1>
          <p style={{ color: "var(--muted)", fontSize: 14 }}>It has been used, replaced, or has run out. Ask the person who sent it for a new one.</p>
        </>
      ) : (
        <>
          <h1 style={{ fontSize: 24, margin: "0 0 6px" }}>{inv.kind === "reset" ? "Choose a new password" : `Join ${inv.business}`}</h1>
          <p style={{ color: "var(--muted)", fontSize: 14, margin: "0 0 24px" }}>
            {inv.kind === "reset" ? "You'll be signed out everywhere else."
              : `${inv.role === "owner" ? "You'll be able to see and change everything for this business." : "You'll be able to use the dashboard, inbox and results."}${inv.kind === "join" ? " You already have an account, so use the password you have." : ""}`}
          </p>
          <JoinForm token={token} email={inv.email} kind={inv.kind} min={MIN_PASSWORD} />
        </>
      )}
    </main>
  );
}
