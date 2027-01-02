import Link from "next/link";
import { AccountBar } from "@/app/account/AccountBar";
import { pageBusiness } from "@/server/auth/viewer";
import { billingPage, isLive } from "@/server/features/billing";
import { ManageButton, StartButton } from "./Buttons";

export const dynamic = "force-dynamic";

const box: React.CSSProperties = { padding: 20, marginBottom: 24, background: "var(--panel)", border: "1px solid var(--border)", borderRadius: "var(--radius)", fontSize: 14 };

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const b = await pageBusiness("/billing", "owner");
  if (!b) return <main style={{ maxWidth: 600, margin: "0 auto", padding: 64 }}><h1>No business yet</h1></main>;
  const { from } = await searchParams;
  const { tenant } = b;
  const d = await billingPage(tenant);
  const money = (cents: number, currency: string) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "symbol", minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
  const day = (x: Date) => x.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: tenant.timezone });
  const places = (n: number) => `${n} location${n === 1 ? "" : "s"}`;
  const row = d.state === "on" ? d.row : null, live = isLive(row);
  const each = row?.unitAmount && row.currency && row.quantity ? `${money(row.unitAmount * row.quantity, row.currency)} a month for ${places(row.quantity)}` : "";

  return (
    <main style={{ maxWidth: 700, margin: "0 auto", padding: "40px 24px 100px", overflowWrap: "anywhere" }}>
      <AccountBar viewer={b.viewer} current={tenant.slug} />
      <Link href="/dashboard" style={{ color: "var(--muted)", fontSize: 13, textDecoration: "none" }}>← dashboard</Link>
      <h1 style={{ fontSize: 26, margin: "8px 0 2px" }}>Billing</h1>
      <p style={{ color: "var(--muted)", margin: "0 0 24px", fontSize: 14 }}>{tenant.settings?.businessName ?? tenant.name}</p>

      {d.state === "on" && d.testMode && <p style={{ ...box, borderColor: "var(--warn)", color: "var(--warn)" }}><strong>Test mode.</strong> No real money moves.</p>}
      {d.state === "on" && d.trouble && <p role="alert" style={{ ...box, borderColor: "var(--warn)" }}>Stripe can&apos;t be reached right now, so this may be out of date. Nothing has been charged by opening this page.</p>}
      {row && row.liveSubscriptions > 1 && <p role="alert" style={{ ...box, borderColor: "var(--danger)", color: "var(--danger)" }}>You have {row.liveSubscriptions} subscriptions, so you may be paying twice. Tell your contact at Leadgen.</p>}

      <section style={box}>
        {d.state === "off" ? <p style={{ margin: 0 }}>Payment isn&apos;t set up yet, so there is nothing to pay here.</p>
          : live && row ? (
            <>
              <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>{
                row.status === "past_due" || row.status === "unpaid" ? "Your last payment didn't go through"
                  : row.status === "paused" ? "Your subscription is paused" : row.status === "trialing" ? "Your free trial is running" : "Your subscription is active"}</h2>
              <p style={{ margin: "0 0 16px", color: "var(--muted)" }}>
                {row.status === "past_due" || row.status === "unpaid" ? "The assistant is still answering. Update your card to put it right. "
                  : row.endsAt ? `It's cancelled and runs until ${day(row.endsAt)}. `
                  : row.status === "trialing" && row.periodEnd ? `The first payment is on ${day(row.periodEnd)}. ` : row.status === "active" && row.periodEnd ? `The next payment is on ${day(row.periodEnd)}. ` : ""}
                {each && `${each}.`}
              </p>
              {row.quantity !== null && row.quantity !== d.places && <p style={{ margin: "0 0 16px" }}>You have {places(d.places)} but pay for {row.quantity}. We don&apos;t change what you pay without asking; your contact at Leadgen can.</p>}
              <ManageButton label={row.status === "past_due" || row.status === "unpaid" ? "Update your card" : "Card, invoices or cancel"} />
            </>
          ) : d.price ? (
            <>
              {row?.status === "canceled" && <p style={{ margin: "0 0 12px" }}>Your last subscription has ended.</p>}
              {from === "checkout" && <p role="status" style={{ margin: "0 0 12px" }}>If you have just paid, Stripe may still be confirming it. Load this page again in a moment before paying again.</p>}
              <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>{money(d.price.amount * d.places, d.price.currency)} a month</h2>
              <p style={{ margin: "0 0 16px", color: "var(--muted)" }}>
                {d.places > 1 ? `${money(d.price.amount, d.price.currency)} for each of ${d.places} locations. ` : ""}
                {d.trialDays ? `The first ${d.trialDays} days are free, and you can cancel before they end. ` : ""}
                It renews every month until you cancel. Any tax is shown before you pay. You pay on Stripe&apos;s page; we never see your card.
              </p>
              <StartButton amount={d.price.amount} quantity={d.places} trialDays={d.trialDays} label={d.trialDays ? "Start the free trial" : "Continue to payment"} />
              {row?.customerId && row.subscriptionId && <div style={{ marginTop: 16 }}><ManageButton label="Past invoices" /></div>}
            </>
          ) : <p style={{ margin: 0 }}>{d.trouble ? "Load the page again in a minute." : "There is no price in your currency yet."}</p>}
      </section>

      <section style={box}>
        <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>The last 30 days</h2>
        <p style={{ margin: 0 }}>{d.usage.conversations} conversation{d.usage.conversations === 1 ? "" : "s"}, and {d.usage.calls} call{d.usage.calls === 1 ? "" : "s"} answered ({d.usage.minutes} minute{d.usage.minutes === 1 ? "" : "s"}).</p>
        <p style={{ margin: "6px 0 0", color: "var(--muted)", fontSize: 13 }}>For your information. You aren&apos;t charged by use.</p>
      </section>
    </main>
  );
}
