import type { Metadata } from "next";
import { MIN_PASSWORD, readInvite } from "@/server/auth/accounts";
import s from "../../_app/app.module.css";
import { JoinForm } from "./JoinForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in | Leadgen", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await readInvite(token);
  return (
    <div className={s.door}>
    <p>Leadgen</p>
    <main style={{ overflowWrap: "anywhere" }}>
      {!inv ? (
        <>
          <h1>This link doesn&apos;t work</h1>
          <p className={s.hint}>It has been used, replaced, or has run out. Ask the person who sent it for a new one.</p>
        </>
      ) : (
        <>
          <h1>{inv.kind === "reset" ? "Choose a new password" : `Join ${inv.business}`}</h1>
          <p className={s.hint}>
            {inv.kind === "reset" ? "You'll be signed out everywhere else."
              : `${inv.role === "owner" ? "You'll be able to see and change everything for this business." : "You'll be able to use the dashboard, inbox and results."}${inv.kind === "join" ? " You already have an account, so use the password you have." : ""}`}
          </p>
          <JoinForm token={token} email={inv.email} kind={inv.kind} min={MIN_PASSWORD} />
        </>
      )}
    </main>
    </div>
  );
}
