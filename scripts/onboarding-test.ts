import { acceptInvite, invite } from "@/server/auth/accounts";
import { readFileSync } from "node:fs";
import { eq, like } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { NextRequest } from "next/server";
import { accounts, db, tenants, channelAccounts, knowledgeFacts, locations, staff } from "@/server/db";
import { middleware, config } from "@/middleware";
import { GET as businesses } from "@/app/api/voice/businesses/route";
import { executeTool } from "@/server/agent/tools";
import { screenOutbound } from "@/server/core/guardrails";
import { loadKnowledge } from "@/server/core/knowledge";
import { readNotOffered } from "@/server/core/scope";
import { WAYS_FACT, checkHours, readWays, waysRule, waysValue, type Way } from "@/server/core/ways";
import { buildSystemPrompt } from "@/server/agent/prompt";
import { resolveFastPath } from "@/server/agent/fast-path";
import { whereAnswer } from "@/server/agent/where";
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

// Nobody is signed in here, and a password in .env would close the pages and routes these call.
delete process.env.ADMIN_PASSWORD;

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

    check("with none of the newer questions answered, nothing is added", tenant.settings.serviceMinutes === undefined && tenant.settings.bookingsAtOnce === undefined &&
      tenant.settings.bookingNoun === "visit" && !known.includes("Not offered") && !known.includes("Where the work happens"));

    console.log("\nA business customers come to");
    const salon = await createBusiness(input({
      trade: "other", ways: ["visit"], serviceArea: "", address: { street: "300 Example St", city: "Austin", region: "TX", postcode: "78701" }, atOnce: "3", notOffered: "nails,  waxing\nNails, make-up and hair extensions",
      hours: [{ day: 2, open: "13:00", close: "17:00" }, { day: 2, open: "09:00", close: "12:00" }, { day: 5, open: "18:00", close: "02:00" }],
      services: [{ name: "Balayage", price: "180", minutes: "180 min" }, { name: "Men's cut", price: "25", minutes: "30" }, { name: "Blow-dry", price: "" }],
    }));
    if (!salon.ok) throw new Error(JSON.stringify(salon.errors));
    const shop = (await db.query.tenants.findFirst({ where: eq(tenants.slug, salon.slug) }))!;
    const shopPlace = (await db.query.locations.findFirst({ where: eq(locations.tenantId, shop.id) }))!;
    const shopFacts = await db.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, shop.id) });
    for (const ways of [["online"], ["travel"]] as Way[][]) {
      const v = validateSetup(input({ ways, address: { street: "1 Home Lane", city: "Austin", region: "", postcode: "" } }));
      check(`${ways}: an address typed and then hidden is not saved`, v.ok && v.plan.address === null);
    }
    check("a town alone is enough", validateSetup(input({ ways: ["visit"], address: { street: "", city: "Austin", region: "", postcode: "" } })).ok);
    check("its address is saved", shopPlace.addressLine1 === "300 Example St" && shopPlace.city === "Austin" && shopPlace.region === "TX" && shopPlace.postalCode === "78701");
    check("needs no area", shopPlace.serviceArea.length === 0);
    check("its lengths are saved by name, in minutes; blank isn't saved", JSON.stringify(shop.settings.serviceMinutes) === JSON.stringify({ Balayage: 180, "Men's cut": 30 }), JSON.stringify(shop.settings.serviceMinutes));
    check("three at once", shop.settings.bookingsAtOnce === 3 && shop.settings.bookingNoun === "appointment");
    check("what it doesn't do is the fact the call agent reads", shopFacts.find((f) => f.category === "services" && f.key === "Not offered")?.value === "nails, waxing, make-up and hair extensions");
    check("… and it turns that work down", readNotOffered("Do you do waxing?", shopFacts.filter((f) => f.category === "services"))?.kind === "decline");
    const shopPack = await loadKnowledge(shop.id);
    check("the agent is told both openings, and which close the next day", shopPack.factsBlock.includes("Tue 09:00-12:00 and 13:00-17:00, Fri 18:00-02:00 (next day)"), shopPack.factsBlock);
    const friday = await executeTool({ tenant: shop, location: shopPlace, contactId: "", conversationId: "" }, "check_availability", { service: "Men's cut", days: 14, part_of_day: "evening" });
    check("and the calendar offers Friday evening", ((friday.slots ?? []) as { starts_at: string }[]).some((s) => formatInTimeZone(s.starts_at, "America/Chicago", "i HH:mm") === "5 18:00"));

    console.log("\nWhere the work happens reaches the agent");
    const prompt = (t: typeof shop, l: typeof shopPlace, knowledge: Awaited<ReturnType<typeof loadKnowledge>>, channel: "voice" | "sms" = "voice") =>
      buildSystemPrompt({ tenant: t, contact: { displayName: null } as never, location: l, channel, knowledge }).system;
    for (const channel of ["voice", "sms"] as const) check(`${channel}: a salon never asks for an address or sends anyone`, /Customers come to .*Never ask for the customer's address, and never say someone will come out/.test(prompt(shop, shopPlace, shopPack, channel)));
    check("nor says its area isn't set", !shopPack.factsBlock.includes("service area"));
    const unasked = prompt(tenant, location, await loadKnowledge(tenant.id));
    check("a business never asked has no such rule", !/Never ask for the customer's address|goes to its customers|more than one way/.test(unasked));
    const say = async (q: string) => { const f = await resolveFastPath(shop.id, q); return f.kind === "full" ? f.text : null; };
    for (const q of ["Can you come to my house?", "Do you come out to Quincy?"]) check(`'${q}' → they come to us`, (await say(q)) === "We don't travel to customers. We're at 300 Example Street, Austin, Texas, and customers come to us." === true, String(await say(q)));
    check("'Where are you based?' gives the address, with no promise about areas", (await say("Where are you based?")) === "We're at 300 Example Street, Austin, Texas, and customers come to us.", String(await say("Where are you based?")));
    check("'Do you service Fords?' is not taken for a place", (await say("Do you service Fords?")) === null);
    const town = [{ addressLine1: null, city: "Leeds", region: null, serviceArea: ["York"] }];
    const fact = (ways: Way[]) => [{ ...WAYS_FACT, value: waysValue(ways) }];
    check("a town it is in is still given, an old area isn't", whereAnswer("Where are you based?", town, fact(["visit"])) === "We're based in Leeds, and customers come to us.");
    check("online: nobody travels", whereAnswer("How far do you travel?", [], fact(["online"])) === "We work online or by phone, so nobody needs to travel.");
    check("going to customers answers as before", whereAnswer("Do you cover York?", town, fact(["travel", "online"])) === "Yes, we cover York.");
    for (const ways of [["travel"], ["visit"], ["online"], ["travel", "visit"], ["visit", "online"], ["travel", "visit", "online"]] as Way[][]) {
      const rule = waysRule(readWays(fact(ways)), "Biz");
      check(`${ways.join(" + ")} is read back, and has its own rule`, readWays(fact(ways)).join() === ways.join() && /Never ask for the customer's address/.test(rule) === !ways.includes("travel"), rule);
    }
    check("open all day, every day is not an overlap", Object.keys(checkHours([0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: "00:00", close: "00:00" })))).length === 0);
    check("closing as the next opening starts is not an overlap", Object.keys(checkHours([{ day: 6, open: "20:00", close: "02:00" }, { day: 0, open: "02:00", close: "06:00" }])).length === 0);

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
    await refused("an opening under an hour", { hours: [{ day: 1, open: "17:00", close: "17:30" }] }, "hours.1");
    await refused("… and under an hour across midnight", { hours: [{ day: 1, open: "23:30", close: "00:15" }] }, "hours.1");
    await refused("two openings that overlap", { hours: [{ day: 1, open: "09:00", close: "13:00" }, { day: 1, open: "12:00", close: "17:00" }] }, "hours.1");
    await refused("one that runs past midnight into the next day's first", { hours: [{ day: 5, open: "18:00", close: "02:00" }, { day: 6, open: "01:00", close: "09:00" }] }, "hours.6");
    await refused("… and from Saturday night into Sunday", { hours: [{ day: 0, open: "01:00", close: "09:00" }, { day: 6, open: "18:00", close: "02:00" }] }, "hours.0");
    await refused("a second opening left empty", { hours: [{ day: 1, open: "09:00", close: "12:00" }, { day: 1, open: "", close: "" }] }, "hours.1");
    await refused("no answer to where the work happens", { ways: [] }, "ways");
    await refused("going to customers with no area", { ways: ["travel"], serviceArea: "" }, "serviceArea");
    await refused("customers come in, with no town", { ways: ["visit"] }, "address.city");
    await refused("a postcode without its street", { ways: ["visit"], address: { street: "", city: "Austin", region: "", postcode: "78701" } }, "address.postcode");
    await refused("a service on both lists", { notOffered: "gas work, DRAIN cleaning" }, "notOffered");
    for (const n of ["0", "201", "two", "1.5", "-1"]) await refused(`'${n}' customers at once`, { atOnce: n }, "atOnce");
    for (const n of ["10", "481", "an hour", "-30", "90.5"]) await refused(`'${n}' minutes`, { services: [{ name: "Drains", price: "$1", minutes: n }] }, "services.0.minutes");
    await refused("a service longer than any opening", { services: [{ name: "Repipe", price: "$1", minutes: "300" }] }, "services.0.minutes");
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
    check("phone, email, CRM, website and sign-in start undone",
      !(await done("Phone number")) && !(await done("Email")) && !(await done("CRM")) && !(await done("Website allowed to show the chat")) && !(await done("Someone who can sign in")));
    check("prices and on call start done", (await done("Prices the assistant can quote")) && (await done("Someone to get urgent messages")));
    await setWebchatOrigins(tenant.id, "https://example.com");
    // A bare public address: saving it needs no DNS, so this passes offline.
    await addWebhook(tenant.id, "https://8.8.8.8/hooks/onboarding", []);
    check("connecting the CRM and website ticks them", (await done("CRM")) && (await done("Website allowed to show the chat")));
    await db.insert(channelAccounts).values({ tenantId: tenant.id, channel: "voice", externalAccountId: `+1999${process.pid}` });
    check("a number without Twilio is still not ready", !(await done("Phone number")));
    Object.assign(env, { TWILIO_ACCOUNT_SID: "ACtest", TWILIO_AUTH_TOKEN: "test" });
    check("with Twilio set it is", await done("Phone number"));
    const link = await invite(tenant.id, `owner@${base}.example`, "owner", null);
    const joined = link.ok && await acceptInvite(link.token, "correct horse battery");
    check("an owner who has joined ticks sign-in", joined && joined.ok && (await done("Someone who can sign in")));
    await db.delete(accounts).where(eq(accounts.email, `owner@${base}.example`));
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
