import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { openDemo } from "@/server/features/demo-kit";
import s from "../../_site/site.module.css";
import { Chat } from "./Chat";

export const dynamic = "force-dynamic";
// The address is the key, so it isn't passed on to other sites either.
export const metadata: Metadata = { title: "Private demo | Leadgen", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function TryPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const demo = await openDemo(token);
  if (!demo) notFound();
  return (
    <div className={s.site}>
      <main>
        <section>
          <p className={s.formError}>
            A private demo made by Leadgen for {demo.business}. Not affiliated with or endorsed by them, and not their real booking line.
          </p>
          <h1 style={{ fontSize: "clamp(2rem, 7vw, 3rem)", marginTop: 24 }}>Ask the assistant a customer&rsquo;s question</h1>
          <p className={s.lead}>
            You&rsquo;re chatting with an AI, not a person. Nothing here books a visit or reaches {demo.business}.
            Please don&rsquo;t type real names, phone numbers or addresses: we keep the chat until we delete this demo.
          </p>
          <Chat token={token} business={demo.business} agent={demo.agent} questions={demo.questions} />
        </section>
        <section>
          <h2>Want this for your business?</h2>
          <p style={{ margin: "12px 0 22px" }}>Tell us a little about it and a person will reply.</p>
          <Link className={s.cta} href="/#demo">Request a demo</Link>
        </section>
      </main>
    </div>
  );
}
