import { UNCLEAR, VOICES } from "@/server/voice/voices";
import { VoicePicker } from "./Voice";
import { eq } from "drizzle-orm";
import { db, staff } from "@/server/db";
import { listPeople } from "@/server/auth/accounts";
import { Section } from "../_app/parts";
import { NoBusiness, Shell } from "../_app/Shell";
import look from "../_app/app.module.css";
import { code, textButton } from "../_app/styles";
import { pageBusiness } from "@/server/auth/viewer";
import { People } from "./People";
import { loadWorking } from "@/server/settings";
import { WEBHOOK_EVENTS } from "@/server/features/webhooks";
import { recommendedConsentWording } from "@/server/features/lead-intake";
import { loadPrices } from "@/server/features/prices";
import { deleteStaff, deleteWebhook } from "./actions";
import { BusinessForm, CalendarPanel, IntakePanel, OriginsForm, SpendForm, StaffForm, WebhookForm } from "./forms";
import { AddressForm, AtOnceForm, HoursForm, NotOfferedForm, WaysForm } from "./WorkingForms";
import { PricesEditor } from "./PricesEditor";
import { CalendarSync } from "./CalendarSync";
import { calendarStatus } from "@/server/integrations/calendar-sync";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ calendar?: string }> }) {
  const { calendar } = await searchParams;
  const b = await pageBusiness("/settings", "owner");
  if (!b) return <NoBusiness />;
  const { tenant, viewer } = b;
  const s = tenant.settings ?? {};
  const access = await listPeople(tenant.id);
  const prices = (await loadPrices(tenant.id))!;
  const working = await loadWorking(tenant.id);
  const team = await db.query.staff.findMany({ where: eq(staff.tenantId, tenant.id) });
  const app = (process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "");
  const nobodyReachable = !team.some((m) => m.phone && m.alerts);
  const nobodyOnCall = !team.some((m) => m.phone && m.alerts && m.onCall);

  return (
    <Shell b={b} at="/settings" title="Settings" sub="What your assistant knows, and who it tells.">
      <Section title="Business">
        <BusinessForm businessName={s.businessName ?? tenant.name} agentName={s.agentName ?? "Alex"} asrContext={s.asrContext ?? ""} />
      </Section>

      <Section title="Voice" hint="Who your callers hear. Press Hear to listen, then choose one.">
        <VoicePicker options={VOICES} unclear={[...UNCLEAR]} current={s.voice ?? "kokoro:af_heart"} own={Boolean(s.ownVoice)} standard="kokoro:af_heart" />
      </Section>

      <Section title="Services and prices" hint="The assistant quotes these word for word, and no other price. It uses a change from its next reply.">
        <PricesEditor initial={prices} />
      </Section>

      <Section title="What you don't do" hint="The assistant says plainly that you don't do these, instead of booking them.">
        <NotOfferedForm initial={working.notOffered} />
      </Section>

      <Section title="How you see customers" hint="Used for every time the assistant offers and every booking it takes.">
        <AtOnceForm initial={s.bookingsAtOnce ? String(s.bookingsAtOnce) : ""} />
        <div style={{ borderTop: "1px solid var(--border)", margin: "18px 0" }} />
        <WaysForm initial={working.ways} places={working.places} />
      </Section>

      <Section title="Opening hours" hint="A change affects only the times offered from now on. Bookings you already have stay as they are.">
        {working.places.length === 0 && <Warn>This business has no location saved yet, so it has no hours and the assistant can&apos;t offer times.</Warn>}
        {working.places.length > 1 && <Warn>Each location is saved on its own. The assistant can only book into one of them for now, and it doesn&apos;t let you choose which, so check the times it offers after a change.</Warn>}
        {working.places.map((p, i) => (
          <Location key={p.id} name={working.places.length > 1 ? p.name : null} first={i === 0}><HoursForm place={p} /></Location>
        ))}
      </Section>

      <Section title="Address" hint="What the assistant says when someone asks where you are.">
        {working.ways.includes("visit") && working.places.some((p) => !p.address.city) && <Warn>Customers come to you, but there is no town here, so the assistant can&apos;t say where you are.</Warn>}
        {working.places.map((p, i) => (
          <Location key={p.id} name={working.places.length > 1 ? p.name : null} first={i === 0}><AddressForm place={p} ways={working.ways} country={tenant.country} /></Location>
        ))}
      </Section>

      <Section title="Team" hint="Who gets a text when the assistant hands a conversation over. Emergencies go to whoever is on call, at any hour; everything else waits for opening time.">
        {nobodyReachable && <Warn>Nobody will be alerted: add a mobile number for at least one person.</Warn>}
        {!nobodyReachable && nobodyOnCall && <Warn>Nobody is on call, so emergencies after hours go to everyone with alerts on.</Warn>}
        <div style={{ display: "grid", gap: 14 }}>
          {team.map((m) => (
            <div key={m.id} style={{ paddingBottom: 14, borderBottom: "1px solid var(--border)" }}>
              <StaffForm id={m.id} name={m.name} email={m.email} phone={m.phone} role={m.role} alerts={m.alerts} onCall={m.onCall} />
              <form action={deleteStaff} style={{ marginTop: 6 }}>
                <input type="hidden" name="id" value={m.id} />
                <button style={textButton}>Remove {m.name}</button>
              </form>
            </div>
          ))}
          <div>
            <h3 style={{ margin: "0 0 10px", fontSize: 17 }}>Add someone</h3>
            <StaffForm />
          </div>
        </div>
      </Section>

      <Section id="people" title="Who can sign in" hint="Each person has their own email and password, and sees only the businesses they were invited to. Team, above, is who gets texts; it doesn't let anyone sign in.">
        <People people={access.people} waiting={access.waiting} me={viewer.kind === "account" ? viewer.id : null} canReset={viewer.kind === "operator"} />
      </Section>

      <Section title="Leads from forms and listings" hint="Connect your website form, Angi, Thumbtack or Zapier, and those leads get a reply in seconds. This part is easiest for whoever looks after your website.">
        <IntakePanel enabled={Boolean(s.intakeKey)} endpoint={`${app}/api/leads?tenant=${tenant.slug}`} />
        <p style={{ fontSize: 15, color: "var(--muted)", margin: "18px 0 6px" }}>
          Put this next to an unticked checkbox on your form, so leads can be texted straight away:
        </p>
        <code style={code}>
          {recommendedConsentWording(s.businessName ?? tenant.name)}
        </code>
        <details style={{ marginTop: 12, fontSize: 15 }}>
          <summary style={{ padding: "12px 0", cursor: "pointer" }}>Example request for your web developer</summary>
          <code style={code}>
            {`POST ${app}/api/leads?tenant=${tenant.slug}
x-intake-key: <your key>
content-type: application/json

{
  "referrer": "<document.referrer on the first page the visitor opened>",
  "utmSource": "<utm_source from that page's address, if any>",
  "externalId": "<your form's submission id>",
  "name": "Priya Patel",
  "phone": "(617) 555-0142",
  "service": "First appointment",
  "message": "Do you have anything on Thursday afternoon?",
  "consent": {
    "sms": true,
    "language": "<the exact wording shown next to the box>",
    "pageUrl": "https://www.yoursite.com/contact"
  }
}`}
          </code>
          <p style={{ color: "var(--muted)", margin: "8px 0 0" }}>
            &quot;referrer&quot; and &quot;utmSource&quot; show whether a lead was sent by ChatGPT, Gemini, Claude, Perplexity or Copilot. They aren&apos;t
            stored. If your form sends its own &quot;source&quot;, that is used instead: leave it out to have AI assistants counted.
          </p>
        </details>
      </Section>

      <Section title="Website chat" hint="Puts a chat button on your site. Give this line to whoever looks after it: it goes just before </body>.">
        <code style={code}>
          {`<script src="${app}/widget.js" data-tenant="${tenant.slug}" data-name="${attr(s.businessName ?? tenant.name)}" async></script>`}
        </code>
        <OriginsForm origins={s.webchatOrigins ?? []} />
      </Section>

      <Section id="calendar" title="Google or Outlook calendar" hint="Bookings go into your calendar within seconds, with the customer's name and number, and anything you mark as busy there stops being offered. Move or delete a booking there and it changes here too; you tell the customer. Uses your main calendar. Anyone you share that calendar with sees these details.">
        <CalendarSync status={await calendarStatus(tenant.id)} result={calendar} tz={tenant.timezone} />
      </Section>

      <Section title="Bookings in your calendar" hint="For Apple Calendar, or Google and Outlook without connecting them above. Subscribe to this link (in Google: Other calendars → From URL) and every booking appears with the customer's name and number. It carries customer details: share it only with your team.">
        <CalendarPanel url={s.calendarToken ? `${app}/api/calendar/${s.calendarToken}.ics` : null} />
      </Section>

      <Section title="What you pay for leads" hint="Monthly spend per source. The dashboard turns it into cost per lead and cost per booking, so you can see which sources are worth it.">
        <SpendForm spend={s.sourceSpend ?? {}} sources={[
          { key: "google_lsa", label: "Google Local Services" }, { key: "angi", label: "Angi" },
          { key: "thumbtack", label: "Thumbtack" }, { key: "facebook_lead_ad", label: "Facebook lead ads" },
          { key: "website", label: "Website / SEO" }, { key: "ai_assistant", label: "AI assistants (ChatGPT, Gemini…)" }, { key: "voice", label: "Phone (ads, listings)" },
        ]} />
      </Section>

      <Section title="Send to your other software" hint="Every new lead, booking, change and opt-out is sent on as it happens, for a CRM, Zapier or Make. For your developer: it is posted as signed JSON, and the x-leadgen-signature header proves it came from us.">
        {(s.webhooks ?? []).length > 0 && (
          <div style={{ display: "grid", gap: 8, marginBottom: 14 }}>
            {(s.webhooks ?? []).map((w) => (
              <div key={w.url} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: 8, fontSize: 15 }}>
                <span style={{ wordBreak: "break-all" }}>{w.url}</span>
                <span style={{ color: "var(--muted)" }}>{w.events?.length ? w.events.map((e) => e.replace(/[._]/g, " ")).join(", ") : "everything"} · secret {w.secret.slice(0, 10)}…</span>
                <form action={deleteWebhook} style={{ marginLeft: "auto" }}>
                  <input type="hidden" name="url" value={w.url} />
                  <button style={textButton} aria-label={`Remove ${w.url}`}>Remove</button>
                </form>
              </div>
            ))}
          </div>
        )}
        <WebhookForm events={WEBHOOK_EVENTS} />
      </Section>

    </Shell>
  );
}

/** Each location is saved on its own, so its name is shown once there is more than one. */
function Location({ name, first, children }: { name: string | null; first: boolean; children: React.ReactNode }) {
  return (
    <div style={first ? undefined : { borderTop: "1px solid var(--border)", marginTop: 18, paddingTop: 18 }}>
      {name && <h3 style={{ fontSize: 15, margin: "0 0 10px", overflowWrap: "anywhere" }}>{name}</h3>}
      {children}
    </div>
  );
}

/** The snippet is pasted into someone's HTML: escape what would break an attribute. */
function attr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function Warn({ children }: { children: React.ReactNode }) {
  return <p className={look.notice}>{children}</p>;
}
