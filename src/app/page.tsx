import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { Call } from "./_site/Call";
import { Frame } from "./_site/Frame";
import { KINDS } from "./_site/kinds";
import { Order } from "./_site/Order";
import { PickedTrade } from "./_site/Picked";
import { Roll } from "./_site/Roll";
import { Street } from "./_site/Street";
import f from "./_site/front.module.css";

export const metadata: Metadata = {
  title: "Leadgen: somebody to get the phone",
  description: "An AI front desk for businesses that are too busy to pick up. It answers calls, texts, emails and website chat, books people in, and hands over to a person when it should.",
  alternates: { canonical: "/" },
};

export default async function Home({ searchParams }: { searchParams: Promise<{ demo?: string | string[] }> }) {
  const { demo } = await searchParams;
  return (
    <Frame wide ask="#demo">
      <div className={f.front}>
        <PickedTrade>
        <section className={f.hero}>
          <h1><span>Somebody get</span> <span>the phone.</span></h1>
          <div className={f.say}>
            <p>
              Leadgen is an AI front desk for businesses that are too busy to pick up. It&rsquo;s built to answer your calls, texts, emails and website chat,
              find out what people need, book them in, and get you when it should.
            </p>
            <a className={f.go} href="#demo">Request a demo</a>
          </div>
          <Street />
        </section>

        <section className={f.sheet}>
          <div className={f.sheetHead}>
            <h2>Everyone was busy being good at their job.</h2>
            <p>
              Eight calls, one ordinary Tuesday. Someone who reaches voicemail can just try the next name on the list, and you may never
              find out what they wanted. <em>An invented day, not real calls.</em>
            </p>
          </div>
          <Roll />
        </section>

        <section className={f.specimen}>
          <ol>
            <li>
              <p>It says it&rsquo;s an AI assistant for your business, then asks how it can help.</p>
              <h2>Answers</h2>
            </li>
            <li>
              <p>What they need, how soon, and who to call back. It&rsquo;s told to use only the prices and facts you&rsquo;ve given it, and to say it will check with you when it doesn&rsquo;t know.</p>
              <h2>Asks</h2>
            </li>
            <li>
              <p>It offers open times within your business hours and books the one they pick. If it can&rsquo;t help, it passes them to your team. Every conversation is in one inbox.</p>
              <h2>Books</h2>
            </li>
          </ol>
        </section>

        <section id="call" className={f.spread}><Call /></section>
        </PickedTrade>

        <section className={f.flyer}>
          <h2><span>Not its</span> <span>job</span></h2>
          <dl>
            <div>
              <dt style={{ "--size": 10.9 } as React.CSSProperties}>Someone smells gas</dt>
              <dd>
                It gives a fixed safety message: leave the house, don&rsquo;t switch anything on or off, and call 911 (999 in the UK) or the gas company from
                outside. Then it texts whoever is on call, at any hour, once you&rsquo;ve added their mobile.
              </dd>
            </div>
            <div>
              <dt style={{ "--size": 10.7 } as React.CSSProperties}>A customer is angry</dt>
              <dd>
                Formal complaints, refund demands and threats to sue go to your team, and the AI stops replying.
                It looks for particular words, so it won&rsquo;t catch every unhappy customer.
              </dd>
            </div>
            <div>
              <dt style={{ "--size": 11.1 } as React.CSSProperties}>They want a person</dt>
              <dd>
                It tells them someone will get back to them and texts your team. If you&rsquo;re closed and it isn&rsquo;t an
                emergency, that text waits until you open. It can&rsquo;t transfer a live call.
              </dd>
            </div>
          </dl>
        </section>

        <section className={f.directory}>
          <h2>Fair questions</h2>
          <div className={f.entries}>
          <details>
            <summary>Is it a robot?</summary>
            <p>Yes, and it says so. It tells callers at the start of the call, the website chat says it at the top, and anyone who asks is told they&rsquo;re talking to an AI assistant.</p>
          </details>
          <details>
            <summary>Will it work for my kind of business?</summary>
            <p>
              It&rsquo;s set up with your own services, prices and opening hours, so it isn&rsquo;t tied to one trade. But we&rsquo;ve tested it most on
              heating and plumbing calls. Other fields are newer, so tell us what you do and we&rsquo;ll test it on your kind of calls first.
            </p>
            <p>See what it would do for {KINDS.map((k, i) => <Fragment key={k.slug}>{i > 0 && (i === KINDS.length - 1 ? " or " : ", ")}<Link href={`/for/${k.slug}`}>{k.name.toLowerCase()}</Link></Fragment>)}.</p>
          </details>
          <details>
            <summary>What if it gets something wrong?</summary>
            <p>
              Sometimes it will. To limit the damage, your account can have a price range, and a written reply quoting outside it is held for you to check.
              It can only book times that are open in its calendar. You can read every conversation and take over from the inbox.
              Those checks won&rsquo;t catch everything, so read the inbox, especially at the start.
            </p>
          </details>
          <details>
            <summary>What does it cost?</summary>
            <p>We haven&rsquo;t set a price yet, because we&rsquo;re still looking for the first businesses to try it. Asking for a demo doesn&rsquo;t commit you to anything.</p>
          </details>
          <details>
            <summary>Do I keep my number?</summary>
            <p>
              Yes. Your number stays with your phone company. Leadgen answers on a separate number, so you&rsquo;d ask your phone company
              to forward calls to it, and we&rsquo;d need to check that works with your provider first. Texts from Leadgen come from its number, not yours.
            </p>
          </details>
          <details>
            <summary>Does it work with my calendar or job software?</summary>
            <p>
              Google and Outlook calendar: yes. Bookings go into your main calendar, and times you&rsquo;ve marked busy there aren&rsquo;t offered.
              That part is new and we haven&rsquo;t run it for a real business yet, so we&rsquo;d check it with you first. Apple calendar can show the bookings, nothing more.
              It can&rsquo;t read ServiceTitan or Jobber yet, so it won&rsquo;t know about jobs booked there. It can send bookings to other software through a webhook or Zapier.
            </p>
          </details>
          </div>
        </section>

        <Order returned={typeof demo === "string" ? demo : undefined} />
      </div>
    </Frame>
  );
}
