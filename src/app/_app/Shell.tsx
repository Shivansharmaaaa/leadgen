import Link from "next/link";
import { AccountBar } from "@/app/account/AccountBar";
import type { Business } from "@/server/auth/viewer";
import { stripeConfig } from "@/server/integrations/stripe";
import { whoNeedsYou } from "@/server/queries/dashboard";
import s from "./app.module.css";

/** Around every page a business sees: where to go, and how many people are waiting. Staff are only shown what they can open. */
export async function Shell({ b, at, title, sub, beside, children }: {
  b: Business; at: string; title: string; sub?: string; beside?: React.ReactNode; children: React.ReactNode;
}) {
  const owner = b.role === "owner", operator = b.viewer.kind === "operator";
  const { people, held } = await whoNeedsYou(b.tenant.id);
  const waiting = new Set([...people, ...held].map((w) => w.conversationId)).size;
  const link = (href: string, name: string, n = 0) => (
    <Link key={href} href={href} aria-current={at === href ? "page" : undefined}>
      {name}{n > 0 && <span className={s.count}>{n}<span className="unseen"> waiting</span></span>}
    </Link>
  );
  const more = [
    owner && link("/settings", "Settings"),
    owner && link("/audience", "Find customers"),
    owner && stripeConfig() && link("/billing", "Billing"),
    operator && link("/prospects", "Businesses to pitch"),
    operator && link("/setup", "Set up a business"),
  ].filter(Boolean);
  return (
    <div className={s.app}>
      <a href="#main" className={s.skip}>Skip to content</a>
      <div className={`${s.rail} no-print`}>
        <Link href="/dashboard" className={s.mark}>Leadgen</Link>
        <nav aria-label="Main" className={s.tabs}>
          {link("/dashboard", "Today")}
          {link("/inbox", "Inbox", waiting)}
          {link("/results", "Results")}
          {more.length > 0 && <>
            <div className={s.secondary}>{more}</div>
            <details className={s.more}><summary>More</summary><div>{more}</div></details>
          </>}
        </nav>
      </div>
      <main id="main" className={s.page}>
        <AccountBar viewer={b.viewer} current={b.tenant.slug} />
        <header className={s.head}>
          <div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>
          {beside}
        </header>
        {children}
      </main>
    </div>
  );
}

/** The operator has no business yet. A person's own account is sent to /account before this. */
export function NoBusiness() {
  return <main className={s.page}><h1>No business yet</h1><p><Link href="/setup">Set one up</Link></p></main>;
}
