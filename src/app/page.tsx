import type { Metadata } from "next";
import { TRADES } from "@/server/features/demo-request";
import { DemoForm } from "./_site/DemoForm";
import { Frame } from "./_site/Frame";
import s from "./_site/site.module.css";

export const metadata: Metadata = {
  title: "Leadgen: an AI front desk for plumbers, electricians and HVAC",
  description: "Leadgen answers your calls, texts, emails and website chat, books jobs into your open hours, and hands over to a person when it should.",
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
    <Frame>
      <section className={s.hero}>
        <div>
          <h1>You fix the leak. Leadgen gets the phone.</h1>
          <p className={s.lead}>
            Leadgen is an AI front desk for plumbers, electricians and heating and cooling companies. It answers calls, texts,
            emails and website chat, finds out what the customer needs, books the job, and hands over to a person when it should.
          </p>
          <a className={s.cta} href="#demo">Request a demo</a>
        </div>
        <figure className={s.slip}>
          <div className={s.slipHead}>While you were out</div>
          <dl>
            <div><dt>For</dt><dd>You</dd></div>
            <div><dt>Time</dt><dd>2:10 pm</dd></div>
            <div><dt>Caller</dt><dd>Didn&rsquo;t leave a name</dd></div>
            <div className={s.slipWide}><dt>Message</dt><dd>Water heater leaking in the garage. Needs someone this week. Hung up at voicemail.</dd></div>
          </dl>
          <figcaption>An example, not a real call.</figcaption>
        </figure>
      </section>

      <section className={s.problem}>
        <h2>You can&rsquo;t pick up with both hands in a wall.</h2>
        <p>
          When a call goes to voicemail, the customer can just try the next company on the list. You may never find out
          what the job was. Leadgen takes the call instead, and if a call to its number does go unanswered, it texts the caller back.
        </p>
      </section>

      <section>
        <h2>How it works</h2>
        <ol className={s.steps}>
          <li>
            <h3>It answers</h3>
            <p>It says it&rsquo;s an AI assistant for your business, then asks what&rsquo;s wrong.</p>
          </li>
          <li>
            <h3>It gets the details</h3>
            <p>What the job is, how urgent it is, and who to call back. It&rsquo;s told to use only the prices and facts you&rsquo;ve given it, and to say it will check with you when it doesn&rsquo;t know.</p>
          </li>
          <li>
            <h3>It books, or gets you</h3>
            <p>It offers open times within your business hours and books the one they pick. If it can&rsquo;t help, it passes the customer to your team. Every conversation is in one inbox.</p>
          </li>
        </ol>
      </section>

      <section className={s.example}>
        <div>
          <h2>What a call sounds like</h2>
          <p><strong>This is an example we wrote.</strong> Example Plumbing and Dana aren&rsquo;t real. Real calls vary, and there&rsquo;s a short pause before each reply.</p>
        </div>
        <ol className={s.call}>
          {CALL.map(([who, said], i) => (
            <li key={i} className={who === "Leadgen" ? s.us : undefined}><b>{who}</b><span>{said}</span></li>
          ))}
        </ol>
      </section>

      <section>
        <h2>When it shouldn&rsquo;t be the one talking</h2>
        <dl className={s.handover}>
          <div>
            <dt>Someone smells gas</dt>
            <dd>
              It gives a fixed safety message: leave the house, don&rsquo;t switch anything on or off, and call 911 (999 in the UK) or the gas company from
              outside. Then it texts whoever you have on call, at any hour.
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
            <dt>They ask for a person</dt>
            <dd>
              It tells them someone will get back to them and texts your team. If you&rsquo;re closed and it isn&rsquo;t an
              emergency, that text waits until you open. It can&rsquo;t transfer a live call.
            </dd>
          </div>
        </dl>
      </section>

      <section>
        <h2>Fair questions</h2>
        <div className={s.faq}>
          <details>
            <summary>Is it a robot?</summary>
            <p>Yes, and it says so. It tells callers at the start of the call, the website chat says it at the top, and anyone who asks is told they&rsquo;re talking to an AI assistant.</p>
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

      <section id="demo" className={s.demo}>
        <div>
          <h2>See it answer a call</h2>
          <p>Leadgen is new, and we&rsquo;re looking for the first businesses to try it with. Tell us a little about yours and we&rsquo;ll set up a demo.</p>
        </div>
        <DemoForm trades={TRADES} returned={typeof demo === "string" ? demo : undefined} />
      </section>
    </Frame>
  );
}
