import type { Metadata } from "next";
import Link from "next/link";
import { Frame } from "./_site/Frame";
import s from "./_site/site.module.css";

export const metadata: Metadata = { title: "Wrong number | Leadgen" };

export default function NotFound() {
  return (
    <Frame>
      <section>
        <h1>Wrong number.</h1>
        <p className={s.lead}>There&rsquo;s no page at this address. It may have moved, or the link may have a letter missing.</p>
        <Link href="/" className={s.cta}>Go to the front page</Link>
      </section>
    </Frame>
  );
}
