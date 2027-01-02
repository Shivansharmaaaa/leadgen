import Link from "next/link";
import s from "./admin.module.css";

const LINKS = [["/admin", "Businesses"], ["/prospects", "To pitch"], ["/demos", "Demos"], ["/setup", "Set up"], ["/voice", "Try a call"]] as const;

/** Top of every operator page. */
export function AdminNav({ current }: { current: string }) {
  return (
    <header className={s.bar}>
      <Link href="/admin" className={s.mark}>Leadgen</Link>
      <nav aria-label="Operator">
        {LINKS.map(([href, text]) => <Link key={href} href={href} aria-current={href === current ? "page" : undefined}>{text}</Link>)}
      </nav>
      {process.env.ADMIN_PASSWORD && <form action="/api/auth/logout" method="post"><button>Sign out</button></form>}
    </header>
  );
}
