import Link from "next/link";
import { eq } from "drizzle-orm";
import { db, staff } from "@/server/db";
import { listPeople } from "@/server/auth/accounts";
import { AccountBar } from "@/app/account/AccountBar";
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
  if (!b) {
    return <main style={{ maxWidth: 600, margin: "0 auto", padding: 64 }}><h1>No tenant found</h1>
      <p style={{ color: "var(--muted)" }}>Run <code>npm run seed</code>.</p></main>;
  }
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
    <main style={{ maxWidth: 900, margin: "0 auto", padding: "40px 24px 100px" }}>
      <AccountBar viewer={viewer} current={tenant.slug} />
      <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
      <h1 style={{ fontSize: 26, margin: "8px 0 28px" }}>Settings</h1>

      <Section title="Business">
        <BusinessForm businessName={s.businessName ?? tenant.name} agentName={s.agentName ?? "Alex"} asrContext={s.asrContext ?? ""} />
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
            <div key={m.id} style={{ padding: 12, border: "1px solid var(--border)", borderRadius: "var(--radius)" }}>
              <StaffForm id={m.id} name={m.name} email={m.email} phone={m.phone} role={m.role} alerts={m.alerts} onCall={m.onCall} />
              <form action={deleteStaff} style={{ marginTop: 6 }}>
                <input type="hidden" name="id" value={m.id} />
                <button style={{ background: "none", border: 0, color: "var(--muted)", fontSize: 12, cursor: "pointer", padding: 0 }}>Remove {m.name}</button>
              </form>
            </div>
          ))}
          <div style={{ padding: 12, border: "1px dashed var(--border)", borderRadius: "var(--radius)" }}>
            <StaffForm />
          </div>
        </div>
      </Section>

      <Section id="people" title="Who can sign in" hint="Each person has their own email and password, and sees only the businesses they were invited to. Team, above, is who gets texts; it doesn't let anyone sign in.">
        <People people={access.people} waiting={access.waiting} me={viewer.kind === "account" ? viewer.id : null} canReset={viewer.kind === "operator"} />
      </Section>

      <Section title="Lead intake" hint="Leads from forms and marketplaces get a reply in seconds. Texting needs the form's consent wording to name your business; the dashboard tells you if it doesn't.">
        <IntakePanel enabled={Boolean(s.intakeKey)} endpoint={`${app}/api/leads?tenant=${tenant.slug}`} />
        <p style={{ fontSize: 13, color: "var(--muted)", margin: "18px 0 6px" }}>
          Put this next to an unticked checkbox on your form, so leads can be texted straight away:
        </p>
        <code style={{ display: "block", padding: "10px 12px", background: "var(--panel-2)", borderRadius: 6, fontSize: 13, whiteSpace: "pre-wrap", userSelect: "all" }}>
          {recommendedConsentWording(s.businessName ?? tenant.name)}
        </code>
        <details style={{ marginTop: 12, fontSize: 13 }}>
          <summary style={{ cursor: "pointer", color: "var(--muted)" }}>Example request for your web developer</summary>
          <code style={{ display: "block", padding: "10px 12px", background: "var(--panel-2)", borderRadius: 6, fontSize: 12, whiteSpace: "pre-wrap", marginTop: 8 }}>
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

      <Section title="Website chat" hint="Paste this before </body> on your site.">
        <code style={{ display: "block", padding: "10px 12px", background: "var(--panel-2)", borderRadius: 6, fontSize: 13, whiteSpace: "pre-wrap", marginBottom: 14 }}>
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

      <Section title="Send to your CRM" hint="Every new lead, booking, confirmation, reschedule, handover and opt-out is posted as signed JSON. Check the x-leadgen-signature header with your signing secret.">
        {(s.webhooks ?? []).length > 0 && (
          <div style={{ display: "grid", gap: 8, marginBottom: 14 }}>
            {(s.webhooks ?? []).map((w) => (
              <div key={w.url} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: 8, fontSize: 13 }}>
                <span style={{ wordBreak: "break-all" }}>{w.url}</span>
                <span style={{ color: "var(--muted)" }}>{w.events?.length ? w.events.join(", ") : "all events"} · secret {w.secret.slice(0, 10)}…</span>
                <form action={deleteWebhook} style={{ marginLeft: "auto" }}>
                  <input type="hidden" name="url" value={w.url} />
                  <button style={{ background: "none", border: 0, color: "var(--danger)", fontSize: 12, cursor: "pointer" }}>Remove</button>
                </form>
              </div>
            ))}
          </div>
        )}
        <WebhookForm events={WEBHOOK_EVENTS} />
      </Section>

    </main>
  );
}

function Section({ id, title, hint, children }: { id?: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section id={id} style={{ marginBottom: 36, padding: 20, background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius)" }}>
      <h2 style={{ fontSize: 15, textTransform: "uppercase", letterSpacing: 0.6, color: "var(--muted)", margin: "0 0 4px" }}>{title}</h2>
      {hint && <p style={{ color: "var(--muted)", fontSize: 13, margin: "0 0 14px" }}>{hint}</p>}
      {children}
    </section>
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
  return <p style={{ color: "var(--warn)", fontSize: 13, margin: "0 0 12px" }}>{children}</p>;
}
