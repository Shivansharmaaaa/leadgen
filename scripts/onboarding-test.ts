import { readFileSync } from "node:fs";
import { eq, like } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { NextRequest } from "next/server";
import { db, tenants, channelAccounts, knowledgeFacts, locations, staff } from "@/server/db";
import { middleware, config } from "@/middleware";
import { GET as businesses } from "@/app/api/voice/businesses/route";
import { executeTool } from "@/server/agent/tools";
import { screenOutbound } from "@/server/core/guardrails";
import { loadKnowledge } from "@/server/core/knowledge";
import { createBusiness, goLiveStatus, suggestServices, validateSetup, type SetupInput } from "@/server/features/onboarding";
import { addWebhook, setWebchatOrigins } from "@/server/settings";
import { testSlug } from "./test-tenant";

/**
 * Setting up a business: a new tenant has all the agent needs, bad input
 * creates nothing, and the go-live checklist follows real state.
 *
 *   npm run onboarding:test
 */
process.env.LLM_PROVIDER = "scripted";
for (const k of Object.keys(process.env)) if (k.startsWith("TWILIO_")) delete process.env[k];
delete process.env.SMTP_HOST;
delete process.env.TENANT_SLUG;
delete process.env.DEFAULT_TENANT;
const env = process.env as Record<string, string | undefined>;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function main() {
  const base = await testSlug("onboarding-test");
  const mine = like(tenants.slug, `${base}%`);
  await db.delete(tenants).where(mine);
  const count = async () => (await db.query.tenants.findMany({ where: mine })).length;
  const input = (patch: Partial<SetupInput> = {}): SetupInput => ({
    name: base.replace(/-/g, " "), agentName: "Sam", trade: "plumbing", country: "US", timezone: "America/Chicago",
    hours: [{ day: 2, open: "09:00", close: "12:00" }, { day: 4, open: "13:00", close: "17:00" }],
    serviceArea: "Austin, Round Rock\nAustin",
    services: [{ name: "Drain cleaning", price: "149" }, { name: "Water heater", price: "$1,200 - $2,500 fitted" }, { name: "Repiping", price: "" }],
    contact: { name: "Dana", email: "Dana@Example.com", phone: "(512) 555-0101" },
    onCall: { name: "Lee", email: "lee@example.com", phone: "512-555-0102" },
    confirmed: true, ...patch,
  });

  try {
    console.log("\nA new business");
    const made = await createBusiness(input());
    if (!made.ok) throw new Error(JSON.stringify(made.errors));
    check("gets a slug from its name", made.slug === base, made.slug);
    const tenant = (await db.query.tenants.findFirst({ where: eq(tenants.slug, made.slug) }))!;
    const location = (await db.query.locations.findFirst({ where: eq(locations.tenantId, tenant.id) }))!;
    check("country, time zone, currency and vertical", tenant.country === "US" && tenant.timezone === "America/Chicago" &&
      location.timezone === "America/Chicago" && tenant.settings.currency === "USD" && tenant.vertical === "home_services");

    const open = await executeTool({ tenant, location, contactId: "", conversationId: "" }, "check_availability", { service: "Drain cleaning", days: 14 });
    const slots = (open.slots ?? []) as { starts_at: string }[];
    check("the calendar offers slots", open.ok && slots.length > 0, `${slots.length} slots`);
    check("all of them inside its hours, in its time zone", slots.every((s) => {
      const day = Number(formatInTimeZone(s.starts_at, "America/Chicago", "i")), t = formatInTimeZone(s.starts_at, "America/Chicago", "HH:mm");
      return (day === 2 && t >= "09:00" && t <= "11:00") || (day === 4 && t >= "13:00" && t <= "16:00");
    }), slots[0]?.starts_at);

    const facts = await db.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, tenant.id) });
    const prices = Object.fromEntries(facts.filter((f) => f.category === "pricing").map((f) => [f.key, f.value]));
    check("its prices are exactly the confirmed ones", Object.keys(prices).length === 2 &&
      prices["Drain cleaning"] === "$149" && prices["Water heater"] === "$1,200 - $2,500 fitted", JSON.stringify(prices));
    check("unpriced work is offered without a price", facts.find((f) => f.category === "services")?.value === "Drain cleaning, Water heater, Repiping" && facts.length === 3);
    const known = (await loadKnowledge(tenant.id)).factsBlock;
    check("the agent is given the prices, hours and area", known.includes("Drain cleaning: $149") && known.includes("Tue 09:00-12:00") && known.includes("Austin, Round Rock"));
    check("a quote inside the range goes out", screenOutbound("It's $149.", tenant.settings).allow && screenOutbound("Up to $2,500.", tenant.settings).allow);
    check("a price nobody typed is held", !screenOutbound("It's $99.", tenant.settings).allow && !screenOutbound("It's $4,000.", tenant.settings).allow);

    const team = await db.query.staff.findMany({ where: eq(staff.tenantId, tenant.id) });
    const onCall = team.filter((m) => m.onCall);
    check("the contact and who is on call", team.length === 2 && onCall.length === 1 && onCall[0].phone === "+15125550102" &&
      team.some((m) => m.role === "owner" && m.email === "dana@example.com" && m.phone === "+15125550101"));
    const listed = (await (await businesses()).json()) as { businesses: { slug: string; reasons: Record<string, string> }[] };
    check("it can be picked on /voice", Object.values(listed.businesses.find((b) => b.slug === made.slug)?.reasons ?? {}).includes("Drain cleaning"));

    console.log("\nSlugs");
    const [a, b] = await Promise.all([createBusiness(input()), createBusiness(input())]);
    check("two more of the same name at once each get their own", a.ok && b.ok && new Set([a.slug, b.slug, base]).size === 3, a.ok && b.ok ? `${a.slug}, ${b.slug}` : "");

    console.log("\nInvalid input creates nothing");
    const before = await count();
    const refused = async (label: string, patch: Partial<SetupInput>, field: string) => {
      const r = await createBusiness(input(patch));
      check(label, !r.ok && Boolean(r.errors[field]), r.ok ? "created" : JSON.stringify(r.errors));
    };
    await refused("not confirmed", { confirmed: false }, "confirmed");
    await refused("no name", { name: " " }, "name");
    await refused("unknown trade", { trade: "constructor" }, "trade");
    await refused("a time zone from another country", { timezone: "Europe/London" }, "timezone");
    await refused("no opening hours", { hours: [] }, "hours");
    await refused("closing before opening", { hours: [{ day: 1, open: "17:00", close: "08:00" }] }, "hours.1");
    await refused("an impossible time", { hours: [{ day: 1, open: "08:00", close: "25:00" }] }, "hours.1");
    await refused("no service area", { serviceArea: " , " }, "serviceArea");
    await refused("no services", { services: [] }, "services");
    await refused("the same service twice", { services: [{ name: "Drains", price: "$1" }, { name: "drains", price: "$2" }] }, "services.1.name");
    await refused("a price with no amount", { services: [{ name: "Drains", price: "cheap" }] }, "services.0.price");
    await refused("the wrong currency", { services: [{ name: "Drains", price: "£80" }] }, "services.0.price");
    await refused("$6k, which the price check reads as 6", { services: [{ name: "Drains", price: "from $6k" }] }, "services.0.price");
    await refused("a phrase the reply check always holds", { services: [{ name: "Estimate", price: "Free of charge" }] }, "services.0.price");
    await refused("a bad email", { contact: { name: "Dana", email: "dana", phone: "" } }, "contact.email");
    await refused("on call with no mobile", { onCall: null, contact: { name: "Dana", email: "d@example.com", phone: "" } }, "contact.phone");
    await refused("one email for two people", { onCall: { name: "Lee", email: "dana@example.com", phone: "5125550102" } }, "onCall.email");
    const junk = await createBusiness({ name: 5 });
    check("the wrong shape entirely", !junk.ok);
    // Postgres refuses a NUL byte, and the price is the last thing written.
    const broke = await createBusiness(input({ services: [{ name: "Drains", price: "$89\u0000" }] })).then(() => false, () => true);
    check("a failure on the last write undoes the whole business", broke && (await count()) === before);
    check("and no tenant was created by any of them", (await count()) === before, `${before} before and after`);

    console.log("\nPrices");
    const plan = (services: SetupInput["services"], patch: Partial<SetupInput> = {}) => {
      const v = validateSetup(input({ services, ...patch }));
      return v.ok ? v.plan : null;
    };
    const free = plan([{ name: "Estimate", price: "Free" }]);
    check("no amounts at all: every figure is held", free?.priceCeiling === 0 && !screenOutbound("About $80.", { priceCeiling: 0 }).allow);
    check("\"$89 - 2 visits\" is not a range down to 2", plan([{ name: "Plan", price: "$89 - 2 visits" }])?.priceFloor === 89);
    check("pounds in the UK", plan([{ name: "Boiler service", price: "95" }], { country: "GB", timezone: "Europe/London",
      contact: { name: "Jo", email: "jo@example.com", phone: "07700 900123" }, onCall: null })?.services[0].price === "£95");

    console.log("\nPasted website text");
    const found = suggestServices([
      "Our Services", "We have served Austin since 1998.", "• Leak detection", "• Drain cleaning - $149", "Water heater install\tfrom $1,200",
      "Toilet repair", "$95 per visit", "$89 diagnostic visit", "$50 off your first visit!", "Financing on jobs over $3,000", "Call us on 512 555 0100",
    ].join("\n"));
    const got = Object.fromEntries(found.map((s) => [s.name, s.price]));
    check("name and price on one line", got["Drain cleaning"] === "$149" && got["Water heater install"] === "from $1,200", JSON.stringify(got));
    check("price on the next line", got["Toilet repair"] === "$95 per visit");
    check("price before the name", got["diagnostic visit"] === "$89");
    check("a bullet with no price stays unpriced", got["Leak detection"] === "");
    check("offers, small print and prose are left out", found.length === 5, `${found.length} found`);
    const t0 = Date.now();
    suggestServices("$".repeat(50_000) + "\n" + "a ".repeat(25_000) + "\n" + "- ".repeat(25_000));
    check("hostile text is quick", Date.now() - t0 < 500, `${Date.now() - t0}ms`);
    check("suggesting saves nothing", (await count()) === before);

    console.log("\nGo-live checklist follows real state");
    const done = async (label: string) => (await goLiveStatus(made.slug))!.items.find((i) => i.label === label)!.done;
    check("phone, email, CRM, website and dashboard start undone",
      !(await done("Phone number")) && !(await done("Email")) && !(await done("CRM")) && !(await done("Website allowed to show the chat")) && !(await done("This business on the dashboard")));
    check("prices and on call start done", (await done("Prices the assistant can quote")) && (await done("Someone on call for emergencies")));
    await setWebchatOrigins(tenant.id, "https://example.com");
    // A bare public address: saving it needs no DNS, so this passes offline.
    await addWebhook(tenant.id, "https://8.8.8.8/hooks/onboarding", []);
    check("connecting the CRM and website ticks them", (await done("CRM")) && (await done("Website allowed to show the chat")));
    await db.insert(channelAccounts).values({ tenantId: tenant.id, channel: "voice", externalAccountId: `+1999${process.pid}` });
    check("a number without Twilio is still not ready", !(await done("Phone number")));
    Object.assign(env, { TWILIO_ACCOUNT_SID: "ACtest", TWILIO_AUTH_TOKEN: "test", TENANT_SLUG: made.slug });
    check("with Twilio set it is, and TENANT_SLUG ticks the dashboard", (await done("Phone number")) && (await done("This business on the dashboard")));
    delete env.TWILIO_ACCOUNT_SID; delete env.TWILIO_AUTH_TOKEN; delete env.TENANT_SLUG;
    check("an unknown business is null", (await goLiveStatus(`${base}-nope`)) === null);

    console.log("\nSign-in");
    env.ADMIN_PASSWORD = "hunter22";
    for (const path of ["/setup", "/setup/done", "/results"]) {
      const r = await middleware(new NextRequest(`http://app.local${path}`, { headers: { host: "app.local" } }));
      check(`${path} without a session goes to sign-in`, r.status === 307 && Boolean(r.headers.get("location")?.includes("/login")));
    }
    check("and the middleware runs on them", ["/setup/:path*", "/results/:path*"].every((m) => config.matcher.includes(m)));
    const source = readFileSync("src/app/setup/actions.ts", "utf8");
    check("every setup action checks the owner itself", source.match(/export async function/g)?.length === source.match(/await requireOwner\(\)/g)?.length);
  } finally {
    await db.delete(tenants).where(mine);
  }

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
