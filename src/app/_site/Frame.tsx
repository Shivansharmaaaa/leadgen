import Link from "next/link";
import { siteFonts } from "./fonts";
import s from "./site.module.css";

/** Header and footer shared by the public pages. */
export function Frame({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`${s.site} ${siteFonts} ${wide ? s.wideSite : ""}`}>
      <a className={s.skip} href="#main">Skip to content</a>
      <header className={s.top}>
        <Link href="/" className={s.mark}>Leadgen</Link>
        <Link href="/dashboard" className={s.signin}>Owner sign in</Link>
      </header>
      <main id="main">{children}</main>
      <footer className={s.foot}>
        <nav aria-label="Footer">
          <Link href="/privacy">Privacy</Link>
          <Link href="/dashboard">Dashboard</Link>
          <Link href="/inbox">Inbox</Link>
          <Link href="/settings">Settings</Link>
          <Link href="/voice">Voice demo</Link>
          <a href="/widget-demo.html">Website chat demo</a>
        </nav>
        <p>Dashboard, inbox, settings and the voice demo are for signed-in owners.</p>
      </footer>
    </div>
  );
}
