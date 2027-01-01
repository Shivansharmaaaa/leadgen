import Link from "next/link";
import s from "../../_site/site.module.css";

/** Wrong, expired and turned-off links all land here, and it doesn't say which. */
export default function DemoNotFound() {
  return (
    <div className={s.site}>
      <main>
        <section>
          <h1 style={{ fontSize: "clamp(2rem, 7vw, 3rem)" }}>This demo isn&rsquo;t available</h1>
          <p className={s.lead}>
            The link may have expired, been turned off, or been copied without its last few characters.
            Ask the person who sent it for a new one.
          </p>
          <Link className={s.cta} href="/#demo">Request a demo</Link>
        </section>
      </main>
    </div>
  );
}
