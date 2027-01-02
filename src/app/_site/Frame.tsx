import Link from "next/link";
import { siteFonts } from "./fonts";
import { KINDS } from "./kinds";
import s from "./site.module.css";

/** Header and footer shared by the public pages. `ask` is where the demo form is. */
export function Frame({ children, wide, ask = "/#demo" }: { children: React.ReactNode; wide?: boolean; ask?: string }) {
  return (
    <div className={`${s.site} ${siteFonts} ${wide ? s.wideSite : ""}`}>
      <a className={s.skip} href="#main">Skip to content</a>
      <header className={s.top}>
        <Link href="/" className={s.mark}>Leadgen</Link>
        <nav aria-label="Main">
          <a href={ask} className={s.ask}>Request a demo</a>
          <Link href="/dashboard" className={s.signin}>Owner sign in</Link>
        </nav>
      </header>
      <main id="main">{children}</main>
      <footer className={s.foot}>
        <nav aria-label="Kinds of business">
          {KINDS.map((k) => <Link key={k.slug} href={`/for/${k.slug}`}>{k.name}</Link>)}
        </nav>
        <nav aria-label="Footer">
          <Link href="/privacy">Privacy</Link>
          <Link href="/dashboard">Owner sign in</Link>
        </nav>
        <p>Leadgen is an AI front desk. It says so on every call.</p>
      </footer>
    </div>
  );
}
