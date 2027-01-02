import type { Metadata } from "next";
import { TRADES } from "@/server/features/demo-request";
import { DemoForm } from "./_site/DemoForm";
import { Frame } from "./_site/Frame";
import { Roll } from "./_site/Roll";
import { Street } from "./_site/Street";
import f from "./_site/front.module.css";

export const metadata: Metadata = {
  title: "Leadgen: somebody to get the phone",
  description: "An AI front desk for businesses that are too busy to pick up. It answers calls, texts, emails and website chat, books people in, and hands over to a person when it should.",
};

const CALL: [who: "Caller" | "Leadgen", said: string][] = [
  ["Leadgen", "Hi, thanks for calling Example Plumbing. You’re through to an AI assistant. What can I help you with?"],
  ["Caller", "Yeah, my water heater’s leaking. There’s water on the garage floor."],
  ["Leadgen", "Okay, a leaking water heater. Is it a slow drip or a steady flow?"],
  ["Caller", "Slow drip. I’ve put a bucket under it."],
  ["Leadgen", "Got it. I have Tuesday at 10 AM or Tuesday at 2 PM. Which suits you?"],
  ["Caller", "Ten’s good."],
  ["Leadgen", "And what name should I put it under?"],
  ["Caller", "Dana."],
  ["Leadgen", "Thanks, Dana. You’re booked for Tuesday at 10 AM."],
];

export default async function Home({ searchParams }: { searchParams: Promise<{ demo?: string | string[] }> }) {
  const { demo } = await searchParams;
  return (
    <Frame wide>
      <div className={f.front}>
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

        <section className={f.spread}>
          <h2>The call</h2>
          <p className={f.note}>This is an example we wrote. Example Plumbing and Dana aren&rsquo;t real. Real calls vary, and there&rsquo;s a short pause before each reply.</p>
          <ol className={f.talk}>
            {CALL.map(([who, said], i) => (
              <li key={i} className={who === "Leadgen" ? f.us : undefined}><b>{who}</b>{said}</li>
            ))}
          </ol>
        </section>

        <section className={f.flyer}>
          <h2><span>Not its</span> <span>job</span></h2>
          <dl>
            <div>
              <dt>Someone smells gas</dt>
              <dd>
                It gives a fixed safety message: leave the house, don&rsquo;t switch anything on or off, and call 911 (999 in the UK) or the gas company from
                outside. Then it texts whoever is on call, at any hour, once you&rsquo;ve added their mobile.
              </dd>
            </div>
            <div>
              <dt>A customer is angry</dt>
              <dd>
                Strong complaints, refund demands and talk of lawyers go to your team, and the AI stops replying.
                It looks for particular words, so it won&rsquo;t catch every unhappy customer.
              </dd>
            </div>
            <div>
              <dt>They want a person</dt>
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
            <summary>Do I keep my number?</summary>
            <p>
              Yes. Your number stays with your phone company. Leadgen answers on a separate number, so you&rsquo;d ask your phone company
              to forward calls to it, and we&rsquo;d need to check that works with your provider first. Texts from Leadgen come from its number, not yours.
            </p>
          </details>
          <details>
            <summary>Does it work with my calendar or job software?</summary>
            <p>
              Partly. You can see Leadgen&rsquo;s bookings in Google, Apple or Outlook calendar, and send them to other software through a webhook or Zapier.
              It can&rsquo;t read your existing calendar, ServiceTitan or Jobber yet, so it doesn&rsquo;t know about jobs booked there.
            </p>
          </details>
          </div>
        </section>

        <section id="demo" className={f.order}>
          <div>
            <h2>Hear it answer yours</h2>
            <p>
              Leadgen is new. So far we&rsquo;ve tested its phone calls in simulation, and we&rsquo;re looking for the first businesses to try it live with.
              Tell us a little about yours and we&rsquo;ll set up a demo.
            </p>
          </div>
          <DemoForm trades={TRADES} returned={typeof demo === "string" ? demo : undefined} />
        </section>
      </div>
    </Frame>
  );
}
