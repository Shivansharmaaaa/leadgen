import Link from "next/link";
import s from "../_app/app.module.css";
import { WRONG } from "@/server/auth/accounts";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  "no-match": WRONG,
  "wrong-password": "That password isn't right.",
  "too-many": "Too many wrong tries. Wait 15 minutes, then try again.",
  "not-configured": "Sign-in isn't set up: add ADMIN_PASSWORD to the server's environment.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; operator?: string }> }) {
  const { next, error, operator } = await searchParams;
  return (
    <div className={s.door}>
    <p>Leadgen</p>
    <main>
      <h1>Sign in</h1>
      <p className={s.hint}>
        The dashboard and inbox hold your customers&apos; details.
      </p>
      <form method="post" action="/api/auth/login">
        <input type="hidden" name="next" value={next ?? "/dashboard"} />
        {!operator && <label className={s.field}>Email<input name="email" type="email" autoComplete="username" required autoFocus /></label>}
        <label className={s.field}>Password<input name="password" type="password" autoComplete="current-password" required autoFocus={Boolean(operator)} /></label>
        {error && <p role="alert" style={{ color: "var(--danger)", fontSize: 15, margin: 0 }}>{ERRORS[error] ?? "Couldn't sign in."}</p>}
        <button type="submit" className={s.button}>Sign in</button>
      </form>
      <p className={s.hint}>
        {operator ? <Link href="/login">Sign in with your email</Link> : <>
          Forgotten your password? Ask your contact at Leadgen for a new link.{" "}
          <Link href={`/login?operator=1${next ? `&next=${encodeURIComponent(next)}` : ""}`}>Operator sign-in</Link>
        </>}
      </p>
    </main>
    </div>
  );
}
