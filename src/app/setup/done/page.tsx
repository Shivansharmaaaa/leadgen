import Link from "next/link";
import { goLiveStatus } from "@/server/features/onboarding";
import { pageOperator } from "@/server/auth/viewer";
import { switchBusiness } from "@/app/account/actions";

export const dynamic = "force-dynamic";

export default async function SetupDonePage({ searchParams }: { searchParams: Promise<{ b?: string | string[] }> }) {
  await pageOperator("/setup/done");
  const { b } = await searchParams;
  const status = typeof b === "string" ? await goLiveStatus(b) : null;
  if (!status) {
    return <main style={{ maxWidth: 600, margin: "0 auto", padding: 64 }}><h1>No such business</h1>
      <p><Link href="/setup" style={{ color: "var(--accent)" }}>Set one up</Link></p></main>;
  }
  const { tenant, items } = status;
  const name = tenant.settings?.businessName ?? tenant.name;
  const app = (process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "");
  const missing = items.filter((i) => !i.done).length;

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "40px 20px 100px" }}>
      <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
      <h1 style={{ fontSize: 26, margin: "8px 0 24px", overflowWrap: "anywhere" }}>{name} is set up</h1>

      <Section title="Try it now" hint={`Open the voice page, choose "${name}" in the list of businesses, and ask for a price or a time.`}>
        <Link href="/voice" style={{ display: "inline-block", padding: "10px 16px", borderRadius: 8, fontWeight: 600, fontSize: 14,
          background: "var(--accent)", color: "#0b0d10", textDecoration: "none" }}>Talk to the assistant</Link>
      </Section>

      <Section title="Before going live" hint={missing ? `${missing} still to do.` : "Everything here is connected."}>
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {items.map((i) => (
            <li key={i.label} style={{ padding: "10px 0", borderTop: "1px solid var(--border)", fontSize: 14 }}>
              <strong>{i.label}</strong>{" "}
              <span style={{ color: i.done ? "var(--accent)" : "var(--warn)", fontSize: 13 }}>{i.done ? "Ready" : "To do"}</span>
              <div style={{ color: "var(--muted)", fontSize: 13, overflowWrap: "anywhere" }}>{i.detail}</div>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Open its dashboard" hint="The dashboard, inbox, settings and results then show this business. You can switch back at the top of each page.">
        <form action={switchBusiness}>
          <input type="hidden" name="business" value={tenant.slug} />
          <button style={{ padding: "10px 16px", borderRadius: 8, fontWeight: 600, fontSize: 14, border: "1px solid var(--border)", background: "none", color: "var(--text)", cursor: "pointer" }}>Open the dashboard</button>
        </form>
        <p style={{ color: "var(--muted)", fontSize: 13 }}>Calls to this deployment&apos;s own number go to the business named in DEFAULT_TENANT. To send them here, unless that number is registered to another business:</p>
        <code style={code}>{`DEFAULT_TENANT=${tenant.slug}`}</code>
      </Section>

      <Section title="Website chat" hint="Paste this before </body> on their site, then add the site's address under Website chat in Settings.">
        <code style={code}>{`<script src="${app}/widget.js" data-tenant="${tenant.slug}" data-name="${attr(name)}" async></script>`}</code>
      </Section>
    </main>
  );
}

const code: React.CSSProperties = {
  display: "block", padding: "10px 12px", background: "var(--panel-2)", borderRadius: 6, fontSize: 13,
  whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "all",
};

function Section({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 24, padding: 20, background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius)" }}>
      <h2 style={{ fontSize: 15, textTransform: "uppercase", letterSpacing: 0.6, color: "var(--muted)", margin: "0 0 4px" }}>{title}</h2>
      <p style={{ color: "var(--muted)", fontSize: 13, margin: "0 0 14px" }}>{hint}</p>
      {children}
    </section>
  );
}

/** The snippet is pasted into someone's HTML: escape what would break an attribute. */
function attr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
