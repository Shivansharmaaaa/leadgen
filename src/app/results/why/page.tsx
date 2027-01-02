import type { Metadata } from "next";
import Link from "next/link";
import { Section } from "@/app/_app/parts";
import { NoBusiness, Shell } from "@/app/_app/Shell";
import s from "@/app/_app/app.module.css";
import { pageBusiness } from "@/server/auth/viewer";
import { REASONS, whyNot, type Example, type WhyNot } from "@/server/features/why-not";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Why people didn't book | Leadgen" };

const DAYS = 90;
/** Below this, one more person would change the order. */
const ENOUGH = 10;

/** Something to check, never a promise that it will help. */
const CHECK: Partial<Record<WhyNot, string>> = {
  price: "Is there a smaller job or a price range worth adding to what the assistant can say?",
  times: "Were those times really full? Check your opening hours and how many bookings can run at once.",
  not_offered: "If you do offer it, add it to your services or your area so the assistant knows.",
  later: "Worth a call when the time they gave comes round.",
};

export default async function WhyPage() {
  const b = await pageBusiness("/results/why");
  if (!b) return <NoBusiness />;
  const r = await whyNot(b.tenant.id, DAYS), gave = r.people - r.didntSay;

  return (
    <Shell b={b} at="/results" title="Why people didn't book" sub={`What customers said, in the last ${DAYS} days.`} beside={<Link className={s.quiet} href="/results">Back to results</Link>}>
      {r.people === 0 ? (
        <p className={s.notice}><strong>Nothing to show yet.</strong> This fills in when people get in touch and don&apos;t book.</p>
      ) : (
        <>
          <p className={s.notice}>
            <strong>{people(r.people)} got in touch and didn&apos;t book.</strong>{" "}
            {gave === 0 ? "None of them said why." : `${gave} said why. ${r.didntSay === 0 ? "" : `The other ${r.didntSay} didn't say, or said it in a way this page doesn't recognise.`}`}
            {gave > 0 && gave < ENOUGH && " That's too few to see a pattern, so read them one by one."}
          </p>
          {r.said.map((x) => (
            <Section key={x.reason} title={`${REASONS[x.reason]}: ${x.count}`} hint={CHECK[x.reason]}>
              <Words of={x.examples} />
              {x.count > x.examples.length && <p className={s.hint}>The newest {x.examples.length} are shown.</p>}
            </Section>
          ))}
          {r.lastWords.length > 0 && (
            <Section title={`No reason found: ${r.didntSay}`} hint="The last thing some of them said. A reason this page missed would be here.">
              <Words of={r.lastWords} />
            </Section>
          )}
        </>
      )}
      <p className={s.hint}>
        Found by looking for particular words. In our own tests it spotted a little over half the reasons people gave, and about one in ten it gave was wrong, so read the conversation before you act on one.
        People who booked, are still talking, or were passed to your team are left out.
      </p>
    </Shell>
  );
}

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

function Words({ of }: { of: Example[] }) {
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0, maxWidth: 760 }}>
      {of.map((e) => (
        <li key={e.conversationId} className="card" style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <span style={{ flex: "1 1 220px", overflowWrap: "anywhere" }}>&ldquo;{e.words}&rdquo;</span>
          <Link href={`/inbox?c=${e.conversationId}`} style={{ padding: "10px 0" }}>Read it<span className="unseen">: {e.words}</span></Link>
        </li>
      ))}
    </ul>
  );
}
