import Link from "next/link";
import app from "@/app/_app/app.module.css";

const MAIN = [["/admin", "Businesses"], ["/prospects", "To pitch"], ["/admin/outreach", "Outreach"], ["/demos", "Demos"]] as const;
const MORE = [["/setup", "Set up a business"], ["/voice", "Try a call"]] as const;

/** Beside every operator page: the same menu a business has, with the operator's own places in it. */
export function AdminNav({ current }: { current: string }) {
  const link = ([href, text]: readonly [string, string]) => <Link key={href} href={href} aria-current={href === current ? "page" : undefined}>{text}</Link>;
  const more = <>
    {MORE.map(link)}
    {process.env.ADMIN_PASSWORD && <form action="/api/auth/logout" method="post"><button className={app.leave}>Sign out</button></form>}
  </>;
  return (
    <div className={`${app.rail} no-print`}>
      <Link href="/admin" className={app.mark}>Leadgen</Link>
      <nav aria-label="Operator" className={app.tabs}>
        {MAIN.map(link)}
        <div className={app.secondary}>{more}</div>
        <details className={app.more}><summary>More</summary><div>{more}</div></details>
      </nav>
    </div>
  );
}
