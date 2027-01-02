import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  db, channelAccounts, knowledgeFacts, locations, staff, tenants, type BusinessHours, type TenantSettings,
} from "@/server/db";
import { normalizeEmail, normalizePhone } from "@/server/core/phone";
import { PROMISE_PATTERNS } from "@/server/core/guardrails";
import { emailConfigured } from "@/server/channels/email";
import { twilioConfigured } from "@/server/channels/twilio";
import {
  WAYS_FACT, WAY_KEYS, checkHours, longestOpening, readAddress, readAtOnce, readList, readMinutes, readNotDone, sortHours, squash, tooLong, waysValue, type Way,
} from "@/server/core/ways";
import { listPeople } from "@/server/auth/accounts";

/**
 * Setting up a new business from /setup, during a pitch.
 *
 * Everything the agent needs to quote a price and offer a time is written in
 * one transaction, or nothing is. Prices become verified facts the agent
 * quotes word for word, so they are saved only after the owner confirmed them.
 */

export const COUNTRIES = {
  US: {
    label: "United States", currency: "USD", symbol: "$",
    timezones: ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles",
      "America/Anchorage", "Pacific/Honolulu"],
  },
  CA: {
    label: "Canada", currency: "CAD", symbol: "$",
    timezones: ["America/Toronto", "America/Winnipeg", "America/Regina", "America/Edmonton", "America/Vancouver",
      "America/Halifax", "America/St_Johns"],
  },
  GB: { label: "United Kingdom", currency: "GBP", symbol: "£", timezones: ["Europe/London"] },
} as const;
type Country = keyof typeof COUNTRIES;

/**
 * `vertical` scopes the pooled lead-scoring models, so a trade outside home
 * services must not train the home-services one. `terms` mark a short call
 * turn as an enquiry, not small talk.
 */
export const TRADES: Record<string, { label: string; vertical: string; terms: string[] }> = {
  hvac: { label: "Heating and cooling", vertical: "home_services", terms: ["ac", "a/c", "air conditioning", "furnace", "boiler", "heat pump", "hvac", "thermostat", "duct", "filter"] },
  plumbing: { label: "Plumbing", vertical: "home_services", terms: ["drain", "pipe", "pipes", "tap", "faucet", "toilet", "sink", "water heater", "leak", "sewer"] },
  electrical: { label: "Electrical", vertical: "home_services", terms: ["outlet", "socket", "breaker", "fuse", "panel", "wiring", "light", "lights", "ev charger"] },
  roofing: { label: "Roofing", vertical: "home_services", terms: ["roof", "shingles", "tiles", "gutter", "gutters", "flashing", "skylight"] },
  cleaning: { label: "Cleaning", vertical: "home_services", terms: ["clean", "cleaning", "deep clean", "carpet", "carpets", "windows", "move out"] },
  landscaping: { label: "Landscaping and garden", vertical: "home_services", terms: ["lawn", "garden", "yard", "mowing", "tree", "trees", "hedge", "patio"] },
  other_home: { label: "Another home service", vertical: "home_services", terms: [] },
  professional: { label: "Professional services", vertical: "professional_services", terms: [] },
  other: { label: "Something else", vertical: "other", terms: [] },
};

// scripts/*seed*.ts delete and recreate these tenants by slug; "demo-hvac" is also labelled demo data.
export const RESERVED_SLUGS = new Set(["northside-hvac", "northside-hvac-smoke", "demo-hvac", "maple-immigration", "brightpath-admissions",
  "kingfisher-garage", "rowan-pike-lettings", "muddy-paws-grooming", "willow-salon"]);

const text = (max: number) => z.string().max(max);
const Person = z.object({ name: text(200), email: text(200), phone: text(60) });
const SetupSchema = z.object({
  name: text(200), agentName: text(200), trade: text(40), country: text(2), timezone: text(60),
  hours: z.array(z.object({ day: z.number().int().min(0).max(6), open: text(5), close: text(5) })).max(28),
  serviceArea: text(4000),
  /** Where the work happens. Left out by callers that don't ask, such as a demo: an area is then needed, as it always was. */
  ways: z.array(z.enum(WAY_KEYS as [Way, ...Way[]])).max(3).optional(),
  /** Asked only when customers come to the business. Anything typed before that was unticked is not saved. */
  address: z.object({ street: text(400), city: text(400), region: text(400), postcode: text(100) }).optional(),
  /** As typed. Blank is one at a time. */
  atOnce: text(20).optional(),
  services: z.array(z.object({ name: text(300), price: text(300), minutes: text(20).optional() })).max(60),
  /** What the business doesn't do, separated by commas. */
  notOffered: text(8000).optional(),
  contact: Person,
  /** Null: the contact is the one on call. */
  onCall: Person.nullable(),
  confirmed: z.boolean(),
});
export type SetupInput = z.infer<typeof SetupSchema>;

/** Keyed by field ("name", "services.0.price"), so each message shows beside its input. */
export type SetupErrors = Record<string, string>;

type Plan = {
  name: string; agentName: string; trade: string; country: Country; timezone: string;
  hours: BusinessHours[]; serviceArea: string[];
  address: { addressLine1: string | null; city: string | null; region: string | null; postalCode: string | null } | null;
  ways: Way[]; atOnce: number | undefined; notOffered: string[];
  services: Service[];
  staff: { name: string; email: string; phone: string | null; role: string; onCall: boolean }[];
  priceFloor: number | undefined; priceCeiling: number;
};

export { squash };
export const AMOUNT = String.raw`\d[\d,]*(?:\.\d{1,2})?`;
/** A mistyped extra digit would open the range the agent may quote inside. */
const MAX_PRICE = 1_000_000;

const toNumber = (n: string) => Number(n.replace(/,/g, ""));
/** Each amount, or both ends of a range, as written. */
const amountPattern = (symbol: string) =>
  new RegExp(`\\${symbol}\\s?(${AMOUNT})(?:\\s*(?:-|–|—|to)\\s*(\\${symbol})?\\s?(${AMOUNT}))?`, "g");

/** Every amount in a price the agent quotes: what the range it may quote inside is made from. */
export function amountsIn(value: string, symbol: string): number[] {
  return [...value.matchAll(amountPattern(symbol))].flatMap((m) => {
    const a = toNumber(m[1]), b = m[3] ? toNumber(m[3]) : NaN;
    // "$89 - 2 visits" is not a range.
    return b > a ? [a, b] : [a];
  });
}

/** "89" becomes "$89" and "$1500" becomes "$1,500"; anything else stays in the owner's words. */
export function readPrice(raw: string, symbol: string): { value: string; amounts: number[] } | { error: string } {
  const t = squash(raw);
  if (!t) return { value: "", amounts: [] };
  if (t.length > 120) return { error: "Keep the price under 120 characters." };
  let value = new RegExp(`^${AMOUNT}$`).test(t) ? symbol + t : t;
  const foreign = value.match(/[$£€]/g)?.find((c) => c !== symbol);
  if (foreign) return { error: `Use ${symbol}, not ${foreign}, for this country.` };
  if (/^[-–−]\s*[$£€]?\s?\d|[$£€]\s?[-–−]\s?\d/.test(value)) return { error: "A price can't be negative." };
  // The outbound price check reads "$6k" as 6.
  if (/\d\s?k\b/i.test(value)) return { error: `Write the amount in full, like ${symbol}6,500.` };
  if (PROMISE_PATTERNS.some((p) => p.test(value))) {
    return { error: "The assistant may not say that as a promise, so its replies would be held. Use plain words, like \"Free\"." };
  }
  for (const [, a, second, b] of value.matchAll(amountPattern(symbol))) {
    for (const n of [a, b]) {
      if (n?.replace(/,+$/, "").includes(",") && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(n.replace(/,+$/, ""))) {
        return { error: `Check the comma in ${symbol}${n.replace(/,+$/, "")}. Write amounts like ${symbol}1,500 or ${symbol}89.50.` };
      }
    }
    if (second && toNumber(b) < toNumber(a)) return { error: "Put the lower amount first." };
  }
  const amounts = amountsIn(value, symbol);
  if (amounts.some((n) => n > MAX_PRICE)) return { error: `That's over ${symbol}1,000,000. Check the number of zeros.` };
  const free = /\bfree\b/i.test(value);
  if (!amounts.length && !free) return { error: `Include the amount, like ${symbol}89. Leave it blank if you quote each job.` };
  if (amounts.length && amounts.every((n) => n === 0) && !free) return { error: "If there is nothing to pay, write \"Free\"." };
  // It reads "$1500" as 150, so a correct quote would be held.
  value = value.replace(amountPattern(symbol), (m) => m.replace(new RegExp(AMOUNT, "g"), (n) =>
    (/^\d{4,}/.test(n) && amounts.includes(toNumber(n)) ? n.replace(/^\d+/, (d) => Number(d).toLocaleString("en-US")) : n)));
  return { value, amounts: amounts.filter((n) => n > 0) };
}

/** `minutes` is how long it takes, as typed. Blank is not set. */
export type Service = { name: string; price: string; minutes?: string };

/**
 * The rules for a list of services, shared by /setup and /settings. Problems
 * go into `errors` beside the field they belong to. A row `asIs` accepts is
 * already saved and untouched, so it isn't judged again.
 */
export function readServices(input: Service[], symbol: string, errors: SetupErrors, asIs: (i: number) => boolean = () => false) {
  const services: Service[] = [];
  const amounts: number[] = [];
  const seen = new Set<string>();
  input.forEach((s, i) => {
    const service = asIs(i) ? s.name : squash(s.name);
    if (!asIs(i) && (service.length < 2 || service.length > 80)) errors[`services.${i}.name`] = "Service name should be 2–80 characters.";
    else if (seen.has(service.toLowerCase())) errors[`services.${i}.name`] = "That service is already listed.";
    seen.add(service.toLowerCase());
    const price = asIs(i) ? { value: s.price, amounts: amountsIn(s.price, symbol).filter((n) => n > 0) } : readPrice(s.price, symbol);
    if ("error" in price) { errors[`services.${i}.price`] = price.error; return; }
    const length = readMinutes(s.minutes ?? "");
    if ("error" in length) { errors[`services.${i}.minutes`] = length.error; return; }
    amounts.push(...price.amounts);
    services.push({ name: service, price: price.value, minutes: length.value ? String(length.value) : "" });
  });
  return { services, amounts };
}

/**
 * The agent may only quote inside what the owner typed. With no prices, a
 * ceiling of 0 holds every figure for a person.
 */
export const priceRange = (amounts: number[]): { priceFloor: number | undefined; priceCeiling: number } => ({
  priceFloor: amounts.length ? Math.min(...amounts) : undefined,
  priceCeiling: amounts.length ? Math.max(...amounts) : 0,
});

export function validateSetup(raw: unknown): { ok: true; plan: Plan } | { ok: false; errors: SetupErrors } {
  const parsed = SetupSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: Object.fromEntries(parsed.error.issues.map((i) => [i.path.join(".") || "form", "That doesn't look right."])) };
  }
  const input = parsed.data;
  const errors: SetupErrors = {};

  // The same limits as /settings (updateBusiness, upsertStaff), which write
  // straight to the database and so can't join this transaction.
  const name = squash(input.name);
  if (name.length < 2 || name.length > 80) errors.name = "Business name should be 2–80 characters.";
  const agentName = squash(input.agentName);
  if (agentName.length < 1 || agentName.length > 30) errors.agentName = "Agent name should be 1–30 characters.";
  if (!Object.hasOwn(TRADES, input.trade)) errors.trade = "Choose the kind of business.";
  const country = Object.hasOwn(COUNTRIES, input.country) ? (input.country as Country) : null;
  if (!country) errors.country = "Choose a country.";
  else if (!(COUNTRIES[country].timezones as readonly string[]).includes(input.timezone)) errors.timezone = "Choose a time zone in that country.";

  if (!input.hours.length) errors.hours = "Open at least one day, or the assistant has no times to offer.";
  Object.assign(errors, checkHours(input.hours));

  if (input.ways && !input.ways.length) errors.ways = "Tick at least one.";
  // Only asked of a business that goes to its customers.
  const travels = !input.ways || input.ways.includes("travel");
  const area = travels ? readList(input.serviceArea, "Up to 60 areas, separated by commas.") : { items: [] };
  if ("error" in area) errors.serviceArea = area.error;
  else if (travels && !area.items.length) errors.serviceArea = "Add at least one town or area.";
  const place = input.ways?.includes("visit") ? readAddress(input.address ?? { street: "", city: "", region: "", postcode: "" }, true) : null;
  if (place && "errors" in place) for (const [k, v] of Object.entries(place.errors)) errors[`address.${k}`] = v;
  const atOnce = readAtOnce(input.atOnce ?? "");
  if ("error" in atOnce) errors.atOnce = atOnce.error;

  if (!input.services.length) errors.services = "Add at least one service.";
  const { services, amounts } = readServices(input.services, country ? COUNTRIES[country].symbol : "$", errors);
  const longest = Object.keys(errors).some((k) => k.startsWith("hours")) ? null : longestOpening(input.hours);
  input.services.forEach((s, i) => {
    const length = readMinutes(s.minutes ?? "");
    const problem = "value" in length && tooLong(length.value, longest);
    if (problem) errors[`services.${i}.minutes`] ??= problem;
  });
  const notOffered = readNotDone(input.notOffered ?? "", input.services.map((s) => s.name));
  if ("error" in notOffered) errors.notOffered = notOffered.error;

  const people: Plan["staff"] = [];
  const person = (key: "contact" | "onCall", p: z.infer<typeof Person>, role: string, onCall: boolean) => {
    const personName = squash(p.name);
    if (!personName || personName.length > 80) errors[`${key}.name`] = "Name is required.";
    const email = normalizeEmail(p.email);
    if (!email) errors[`${key}.email`] = "That email doesn't look right.";
    else if (people.some((x) => x.email === email)) errors[`${key}.email`] = "Use a different email for each person.";
    const phone = p.phone.trim() ? normalizePhone(p.phone, country ?? "US") : null;
    if (p.phone.trim() && !phone) errors[`${key}.phone`] = `Couldn't read "${p.phone}" as a phone number.`;
    else if (onCall && !phone) errors[`${key}.phone`] = "Whoever gets urgent messages needs a mobile, or they reach nobody.";
    people.push({ name: personName, email: email ?? "", phone, role, onCall });
  };
  person("contact", input.contact, "owner", input.onCall === null);
  if (input.onCall) person("onCall", input.onCall, "tech", true);

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    plan: {
      name, agentName, trade: input.trade, country: country!, timezone: input.timezone,
      hours: sortHours(input.hours), serviceArea: "items" in area ? area.items : [],
      address: place && "address" in place ? place.address : null, ways: input.ways ?? [], atOnce: "value" in atOnce ? atOnce.value : undefined, notOffered: "items" in notOffered ? notOffered.items : [], services, staff: people,
      ...priceRange(amounts),
    },
  };
}

export function slugify(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "") || "business";
}

export async function createBusiness(raw: unknown): Promise<{ ok: true; slug: string } | { ok: false; errors: SetupErrors }> {
  const v = validateSetup(raw);
  if (!v.ok) return v;
  if (!(raw as SetupInput).confirmed) return { ok: false, errors: { confirmed: "Tick the box once the prices and hours are right." } };
  const p = v.plan;
  const trade = TRADES[p.trade];

  const serviceMinutes = Object.fromEntries(p.services.filter((s) => s.minutes).map((s) => [s.name, Number(s.minutes)]));

  const settings: TenantSettings = {
    businessName: p.name, agentName: p.agentName, tone: "warm", currency: COUNTRIES[p.country].currency,
    priceFloor: p.priceFloor, priceCeiling: p.priceCeiling,
    // /voice lists only businesses with a booking noun and reasons to call.
    bookingNoun: p.ways.length && !p.ways.includes("travel") ? "appointment" : "visit",
    outboundReasons: Object.fromEntries(p.services.slice(0, 6).map((s) => [slugify(s.name), s.name])),
    domainTerms: [...new Set([...trade.terms, ...p.services.map((s) => s.name.toLowerCase())])],
    ...(p.trade.startsWith("other") ? {} : { asrContext: `this is a ${trade.label.toLowerCase()} business` }),
    ...(Object.keys(serviceMinutes).length ? { serviceMinutes } : {}),
    ...(p.atOnce ? { bookingsAtOnce: p.atOnce } : {}),
  };

  const slug = await db.transaction(async (tx) => {
    const base = slugify(p.name);
    let tenant: { id: string; slug: string } | undefined;
    for (let n = 1; !tenant; n++) {
      if (n > 200) throw new Error(`no free slug for ${base}`);
      const candidate = n === 1 ? base : `${base}-${n}`;
      if (RESERVED_SLUGS.has(candidate)) continue;
      // Not check-then-insert: two people setting up the same name at once.
      [tenant] = await tx.insert(tenants).values({
        name: p.name, slug: candidate, country: p.country, timezone: p.timezone, vertical: trade.vertical, settings,
      }).onConflictDoNothing({ target: tenants.slug }).returning({ id: tenants.id, slug: tenants.slug });
    }
    const tenantId = tenant.id;
    await tx.insert(locations).values({
      tenantId, name: p.name, country: p.country, timezone: p.timezone, hours: p.hours, serviceArea: p.serviceArea, ...p.address,
    });
    await tx.insert(staff).values(p.staff.map((m) => ({ tenantId, ...m })));
    await tx.insert(knowledgeFacts).values([
      { tenantId, category: "services", key: "Offered", value: p.services.map((s) => s.name).join(", ") },
      ...p.services.filter((s) => s.price).map((s) => ({ tenantId, category: "pricing", key: s.name, value: s.price })),
      // The same fact the seeded businesses have, which the call agent reads to turn that work down.
      ...(p.notOffered.length ? [{ tenantId, category: "services", key: "Not offered", value: p.notOffered.join(", ") }] : []),
      ...(p.ways.length ? [{ tenantId, ...WAYS_FACT, value: waysValue(p.ways) }] : []),
    ]);
    return tenant.slug;
  });
  return { ok: true, slug };
}

/* ── Suggestions from pasted website text ───────────────────────────────── */

const PRICE_IN_LINE = new RegExp(
  String.raw`(?:\b(?:from|starting (?:at|from)|starts (?:at|from))\s+)?[$£€]\s?${AMOUNT}(?:\s*(?:-|–|—|to)\s*[$£€]?\s?${AMOUNT})?`, "i");
/** Offers and small print carry amounts that are not a service's price. */
const NOT_A_PRICE = /\b(?:off|save|savings?|discounts?|coupons?|financing|gift|reviews?|over|rebates?)\b/i;
const BULLET = /^[\s•·▪●*✓✔–—-]+/;
const AFTER_PRICE = /^(?:[/+(,.;]|per\b|each\b|flat\b|an?\b|and up\b|plus\b|\+|waived\b|inc)/i;

function serviceName(raw: string): string | null {
  const s = squash(raw).replace(BULLET, "").replace(/[\s:|.…(–—-]+$/, "")
    .replace(/\s+(?:is|are|costs?|for|only|just)$/i, "").replace(/[\s:|.…(–—-]+$/, "");
  if (s.length < 3 || s.length > 80 || !/[a-z]{2}/i.test(s) || s.split(" ").length > 8) return null;
  return /^(?:we|our|you|your|i|it|call|get|if|and|or)\b|^(?:prices?|pricing|services?)$/i.test(s) ? null : s;
}

/**
 * Services and prices found in text the owner pasted. Plain rules, no model
 * and no fetching: a guess here would become a price the agent quotes, and
 * fetching an address someone typed would let them reach internal servers.
 * These are suggestions; nothing is saved until the owner adds and confirms it.
 */
export function suggestServices(pasted: string): { name: string; price: string }[] {
  const found = new Map<string, { name: string; price: string }>();
  let heading: string | null = null;
  for (const raw of pasted.slice(0, 50_000).split(/\r?\n/)) {
    const line = squash(raw).slice(0, 300);
    if (!line) continue;
    const m = NOT_A_PRICE.test(line) ? null : line.match(PRICE_IN_LINE);
    let name: string | null = null;
    let price = "";
    if (m) {
      const before = line.slice(0, m.index);
      const after = line.slice(m.index! + m[0].length).trim();
      price = line.slice(m.index).slice(0, 120).trim();
      if (/[a-z]/i.test(before)) name = serviceName(before);
      // "$89 diagnostic visit" names it after; otherwise the line above does.
      else if (after && !AFTER_PRICE.test(after)) { name = serviceName(after.replace(/^for\s+/i, "")); price = m[0]; }
      else name = heading;
      heading = null;
    } else if (!/[$£€]/.test(line)) {
      heading = serviceName(line);
      if (/^[•·▪●*✓✔–—-]\s*\S/.test(line) && !/[.!?]$/.test(line)) name = heading;
    }
    if (!name) continue;
    const key = name.toLowerCase();
    // A bulleted name followed by its price on the next line is one service.
    if (!found.get(key)?.price) found.set(key, { name, price });
    if (found.size >= 40) break;
  }
  return [...found.values()];
}

/* ── What is still missing before going live ────────────────────────────── */

export type ChecklistItem = { label: string; done: boolean; detail: string };

export async function goLiveStatus(slug: string) {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.slug, slug) });
  if (!tenant) return null;
  const [accounts, team, facts] = await Promise.all([
    db.query.channelAccounts.findMany({ where: eq(channelAccounts.tenantId, tenant.id) }),
    db.query.staff.findMany({ where: eq(staff.tenantId, tenant.id) }),
    db.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, tenant.id) }),
  ]);
  const s = tenant.settings ?? {};
  const owners = (await listPeople(tenant.id)).people.filter((p) => p.role === "owner").length;

  // The same routing as tenantForNumber: a registered number wins, then the
  // deployment's own number goes to DEFAULT_TENANT.
  const shared = process.env.TWILIO_PHONE_NUMBER;
  const sharedOwner = shared
    ? await db.query.channelAccounts.findFirst({ where: eq(channelAccounts.externalAccountId, shared) })
    : undefined;
  const number = accounts.find((a) => a.channel === "voice" || a.channel === "sms")?.externalAccountId
    ?? (shared && !sharedOwner && (process.env.DEFAULT_TENANT ?? "northside-hvac") === slug ? shared : undefined);
  const inbox = accounts.find((a) => a.channel === "email")?.externalAccountId;
  const prices = facts.filter((f) => f.category === "pricing").length;
  const onCall = team.find((m) => m.onCall && m.alerts && m.phone);
  const origins = s.webchatOrigins ?? [];
  const hooks = s.webhooks ?? [];

  const items: ChecklistItem[] = [
    { label: "Prices the assistant can quote", done: prices > 0,
      detail: prices ? `${prices} confirmed.` : "None yet, so it will offer to check with the team instead of quoting." },
    { label: "Someone to get urgent messages", done: Boolean(onCall),
      detail: onCall ? `${onCall.name}. Texts need the phone number below to be working.` : "Add a mobile and tick On call in Settings." },
    { label: "Someone who can sign in", done: owners > 0,
      detail: owners ? `${owners} owner${owners === 1 ? "" : "s"} can sign in and see only this business.` : "Open its dashboard, then Settings, Who can sign in, and make a link for its owner." },
    { label: "Phone number", done: Boolean(number) && twilioConfigured(),
      detail: !twilioConfigured() ? "Twilio isn't set up: TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are missing."
        : number ? `${number} is answered as this business.`
        : "No number is routed to this business yet, so real calls and texts don't reach it." },
    { label: "Email", done: emailConfigured() && Boolean(inbox) && Boolean(process.env.EMAIL_INBOUND_TOKEN),
      detail: !emailConfigured() ? "Sending isn't set up: SMTP_HOST and EMAIL_FROM are missing."
        : !inbox ? "No inbox address is connected to this business yet."
        : !process.env.EMAIL_INBOUND_TOKEN ? "It can send, but EMAIL_INBOUND_TOKEN is missing, so replies don't come in."
        : `${inbox} is connected.` },
    { label: "Website allowed to show the chat", done: origins.length > 0,
      detail: origins.length ? origins.join(", ") : "Add the site's address under Website chat in Settings, or the chat won't answer there." },
    { label: "CRM", done: hooks.length > 0,
      detail: hooks.length ? `${hooks.length} endpoint${hooks.length === 1 ? "" : "s"} connected.` : "Optional: add an endpoint under Send to your CRM in Settings." },
  ];
  return { tenant, items };
}
