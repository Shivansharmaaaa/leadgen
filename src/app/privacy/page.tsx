import type { Metadata } from "next";
import { Frame } from "../_site/Frame";
import s from "../_site/site.module.css";

export const metadata: Metadata = { title: "Privacy (draft) | Leadgen", robots: { index: false } };

export default function Privacy() {
  return (
    <Frame>
      <article className={s.prose}>
        <h1>Privacy</h1>
        <p className={s.draft}>
          <strong>Draft, pending legal review.</strong> This describes what the software does today. It isn&rsquo;t a finished legal notice.
          Still to add: our legal name, postal address, a contact address for privacy requests, and how long we keep things.
        </p>

        <h2>If you ask for a demo</h2>
        <p>
          We store what you type in the form: your name, business, kind of business, city and email, and your phone number and message if you add them.
          We use it to reply to you about a demo. The form doesn&rsquo;t sign you up to a mailing list or start any automatic calls, texts or emails to you.
          If our email is set up, a copy of the request is emailed to us.
        </p>
        <p>To limit spam, the server holds your IP address in memory and counts requests from it. We don&rsquo;t save it with your request.</p>

        <h2>Cookies and tracking</h2>
        <p>
          This page and the home page set no cookies and have no analytics or advertising trackers. Signing in as an owner sets one cookie that keeps
          you signed in for up to 12 hours. The website chat saves your chat session in your browser so the conversation is still there when you come back.
        </p>
        <p>
          On a business&rsquo;s own website, the chat also reads which site sent you there and the link&rsquo;s &ldquo;utm_source&rdquo; tag, to tell whether an AI
          assistant such as ChatGPT recommended the business. It keeps the site&rsquo;s name, not the full address, in your browser until you close the tab, and
          sends it with your messages. A business&rsquo;s contact form may send us the linking address and tag too. We check
          them, don&rsquo;t save them, and record only whether an AI assistant sent you.
        </p>

        <h2>If you contact a business that uses Leadgen</h2>
        <p>That business decides how your details are used, so ask them first. On their behalf, Leadgen stores:</p>
        <ul>
          <li>your name, phone number and email address, when you give them or contact the business from them;</li>
          <li>what you write, and what you say on a call, as text;</li>
          <li>the time and length of calls, and your bookings and enquiries;</li>
          <li>facts from the conversation that help with the job, such as the equipment you have or how to get in;</li>
          <li>how you got in touch, such as a call, a form or a link from an AI assistant;</li>
          <li>your contact permissions, including any request to stop.</li>
        </ul>
        <p>Leadgen doesn&rsquo;t save audio recordings of phone calls today.</p>

        <h2>Who else handles it</h2>
        <p>Depending on how a business is set up, details pass through:</p>
        <ul>
          <li>Twilio, for calls and texts, including turning speech into text and text into speech;</li>
          <li>Anthropic, whose AI model writes replies, unless the model runs on our own computers;</li>
          <li>Voyage AI, if it&rsquo;s used to search a business&rsquo;s information for an answer;</li>
          <li>an email provider, for email;</li>
          <li>Meta, for Instagram, Messenger and WhatsApp messages;</li>
          <li>the business&rsquo;s own customer software and calendar, if it connects them.</li>
        </ul>
        <p>
          Leadgen also learns which kinds of enquiry turn into jobs, across businesses. That uses things like the type of job, the time of day
          and the business&rsquo;s own area, not names, contact details or messages.
        </p>

        <h2>Stopping messages</h2>
        <p>Reply STOP to a text, or say you don&rsquo;t want to be contacted again. You&rsquo;ll get one confirmation, and the business&rsquo;s Leadgen account marks you as do-not-contact.</p>

        <h2>Seeing or deleting your details</h2>
        <p>
          A business can erase a person from its Leadgen inbox. That deletes their details, messages, calls and bookings, and keeps only a
          scrambled code for each phone number and email, so they aren&rsquo;t contacted again by mistake. Copies already sent to the business&rsquo;s other software
          have to be deleted there.
        </p>
        <p>To see or delete a demo request, contact us. [Contact address to be added before launch.]</p>

        <h2>How long we keep it</h2>
        <p>There&rsquo;s no automatic deletion yet. Details stay until someone deletes them.</p>
      </article>
    </Frame>
  );
}
