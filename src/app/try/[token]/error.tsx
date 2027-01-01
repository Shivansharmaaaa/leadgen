"use client";

import s from "../../_site/site.module.css";

export default function DemoError({ reset }: { reset: () => void }) {
  return (
    <div className={s.site}>
      <main>
        <section>
          <h1 style={{ fontSize: "clamp(2rem, 7vw, 3rem)" }}>The demo didn&rsquo;t load</h1>
          <p className={s.lead} role="alert">Something went wrong on our side. Your link is still fine.</p>
          <button type="button" className={s.cta} onClick={reset}>Try again</button>
        </section>
      </main>
    </div>
  );
}
