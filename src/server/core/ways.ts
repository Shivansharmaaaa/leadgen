import type { BusinessHours } from "@/server/db";

/**
 * How a business works, whatever its field: when it is open, where the work
 * happens, what it doesn't do and how long things take. Plain rules shared by
 * /setup, /settings and what the agent is told. No database here, so a form in
 * the browser can use the same lists.
 */

export const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/** Postgres refuses NUL, and the rest would be read out or break the facts block. */
export const HIDDEN = /[\u0000-\u0008\u000e-\u001f\u007f]/;

/* ── Where the work happens ─────────────────────────────────────────────── */

/** Kept as a fact, so the agent reads it with the rest. A business that never answered has no such fact. */
export const WAYS_FACT = { category: "location", key: "Where the work happens" } as const;
export const WAYS = {
  travel: { label: "We go to them", fact: "we go to the customer" },
  visit: { label: "They come to us", fact: "the customer comes to us" },
  online: { label: "Online or by phone", fact: "online or by phone" },
} as const;
export type Way = keyof typeof WAYS;
export const WAY_KEYS = Object.keys(WAYS) as Way[];

type Fact = { category: string; key: string; value: string };
export const waysValue = (ways: readonly Way[]) => WAY_KEYS.filter((w) => ways.includes(w)).map((w) => WAYS[w].fact).join("; ");
/** Empty when the business was never asked: everything then works as it did before the question. */
export function readWays(facts: Fact[]): Way[] {
  const value = facts.find((f) => f.category === WAYS_FACT.category && f.key === WAYS_FACT.key)?.value.split(";").map(squash) ?? [];
  return WAY_KEYS.filter((w) => value.includes(WAYS[w].fact));
}
/** They answered, and nobody goes out to customers. */
export const staysPut = (ways: readonly Way[]) => ways.length > 0 && !ways.includes("travel");

const ASKED_WHERE = "If they ask where to come, give the address in the facts. If there is no street address there, give the town and say the team will confirm the rest.";

/** The rule the agent follows, or "" when the business was never asked. */
export function waysRule(ways: readonly Way[], business: string): string {
  if (!ways.length) return "";
  const has = (w: Way) => ways.includes(w);
  const NOT_OUT = "Never ask for the customer's address, and never say someone will come out, call round or be sent to them";
  if (ways.length === 1) {
    if (has("travel")) return `- ${business} goes to its customers. Never tell them to come in.`;
    if (has("visit")) return `- Customers come to ${business}. ${NOT_OUT}. Wherever these instructions talk about a visit or getting someone out, it means the customer coming in. ${ASKED_WHERE}`;
    return `- ${business} works online or by phone, and nobody travels. ${NOT_OUT}, and never ask them to come in. Wherever these instructions talk about a visit or getting someone out, it means an online or phone appointment.`;
  }
  const kinds = [has("travel") && "going to the customer", has("visit") && "the customer coming in", has("online") && "online or by phone"].filter(Boolean);
  return `- ${business} works in more than one way: ${kinds.join(", or ")}. Ask which they would like before you book. ` +
    (has("travel") ? "Ask for an address only if someone is going to them." : `${NOT_OUT}.`) +
    (has("visit") ? ` ${ASKED_WHERE}` : "");
}

/* ── Lists and numbers typed into a form ────────────────────────────────── */

/** "cats, boarding" or one per line, as a list without repeats. */
export function readList(raw: string, tooMuch: string, max = 60, each = 80): { items: string[] } | { error: string } {
  if (HIDDEN.test(raw)) return { error: "Remove the hidden characters and type it again." };
  const items = raw.split(/[,\n]/).map(squash).filter(Boolean)
    .filter((x, i, all) => all.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i);
  return items.length > max || items.some((x) => x.length > each) ? { error: tooMuch } : { items };
}

/** What the business doesn't do. `offered` are the services it does, which can't be on both lists. */
export function readNotDone(raw: string, offered: string[]): { items: string[] } | { error: string } {
  const list = readList(raw, "Up to 60 things, separated by commas, each under 120 characters.", 60, 120);
  if ("error" in list) return list;
  const both = list.items.find((x) => offered.some((o) => squash(o).toLowerCase() === x.toLowerCase()));
  return both ? { error: `"${both}" is also on your list of services. Take it off one of them.` } : list;
}

/** Blank is unset, which books one customer at a time. */
export function readAtOnce(raw: string): { value: number | undefined } | { error: string } {
  const t = raw.trim();
  if (!t) return { value: undefined };
  const n = /^\d{1,4}$/.test(t) ? Number(t) : NaN;
  return n >= 1 && n <= 200 ? { value: n } : { error: "Use a whole number from 1 to 200, or leave it blank for one at a time." };
}

/** "90" or "90 min". Blank is unset. */
export function readMinutes(raw: string): { value: number | undefined } | { error: string } {
  const t = raw.trim();
  if (!t) return { value: undefined };
  const n = Number(t.match(/^(\d{1,4})\s*(?:m|mins?|minutes?)?\.?$/i)?.[1] ?? NaN);
  return n >= 15 && n <= 480 ? { value: n } : { error: "Write it in minutes, from 15 to 480 (8 hours), like 90. Leave it blank if you're not sure." };
}

/* ── The address ────────────────────────────────────────────────────────── */

export type Address = { street: string; city: string; region: string; postcode: string };
/** What the owner is told beside the street, wherever it is asked for. */
export const STREET_WARNING = "The assistant gives this to anyone who asks. If it's your home and you'd rather it didn't, leave the street and postcode blank: it will give the town, and say your team will confirm the address.";

/**
 * A business customers come to needs its town, or the assistant can't say even
 * roughly where it is. The street stays optional: without it there is an
 * honest answer, and requiring it would make people who work from home publish it.
 */
export function readAddress(raw: Address, needsTown: boolean): { address: { addressLine1: string | null; city: string | null; region: string | null; postalCode: string | null } } | { errors: Partial<Record<keyof Address, string>> } {
  const errors: Partial<Record<keyof Address, string>> = {};
  const read = (key: keyof Address, max: number) => {
    if (HIDDEN.test(raw[key])) errors[key] = "Remove the hidden characters and type it again.";
    const t = squash(raw[key]);
    if (t.length > max) errors[key] = `Keep this under ${max} characters.`;
    return t || null;
  };
  const address = { addressLine1: read("street", 120), city: read("city", 80), region: read("region", 80), postalCode: read("postcode", 12) };
  if (needsTown && !address.city) errors.city ??= "Add the town or city, so the assistant can say where you are.";
  else if (address.addressLine1 && !address.city) errors.city ??= "Add the town or city for this street.";
  // On its own a UK postcode is as good as the street.
  if (address.postalCode && !address.addressLine1) errors.postcode ??= "Leave the postcode blank if you're leaving out the street. It gives away nearly as much.";
  return Object.keys(errors).length ? { errors } : { address };
}

/* ── Opening hours ──────────────────────────────────────────────────────── */

const DAY = 1440, WEEK = 7 * DAY;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const minutes = (t: string) => (t === "24:00" ? DAY : /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : NaN);
/** The day after, too: a close at or before the open is the next morning. */
export const pastMidnight = (h: { open: string; close: string }) => Boolean(h.open && h.close) && h.close <= h.open;
const openFor = (h: BusinessHours) => minutes(h.close) - minutes(h.open) + (pastMidnight(h) ? DAY : 0);

/** The longest single opening, in minutes: a service that takes longer could never be booked. Null with no hours. */
export const longestOpening = (hours: BusinessHours[]) => (hours.length ? Math.max(...hours.map(openFor)) : null);
export const tooLong = (length: number | undefined, longest: number | null) =>
  length && longest && length > longest ? `That's longer than any of your openings (the longest is ${longest} minutes), so it could never be booked.` : null;

/** In order, with midnight written one way: a time field has no 24:00. */
export const sortHours = (hours: BusinessHours[]): BusinessHours[] => hours.map(({ day, open, close }) => ({ day, open, close: close === "24:00" ? "00:00" : close }))
  .sort((a, b) => a.day - b.day || (a.open < b.open ? -1 : a.open > b.open ? 1 : 0));

/** Problems keyed by day ("hours.5"). A day may open more than once, and may run past midnight. */
export function checkHours(hours: BusinessHours[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const h of hours) {
    const length = openFor(h);
    if (Number.isNaN(length) || h.open === "24:00") errors[`hours.${h.day}`] = "Enter an opening and a closing time.";
    else if (length < 60) errors[`hours.${h.day}`] ??= "Each opening should be at least an hour.";
  }
  if (Object.keys(errors).length) return errors;
  const spans = hours.map((h) => ({ h, start: h.day * DAY + minutes(h.open), length: openFor(h) })).sort((a, b) => a.start - b.start);
  spans.forEach((a, i) => {
    if (spans.length < 2) return;
    const b = spans[(i + 1) % spans.length];
    // Saturday night runs into Sunday, the first day of the week.
    const gap = b.start - a.start + (i === spans.length - 1 ? WEEK : 0);
    if (a.length <= gap) return;
    errors[`hours.${b.h.day}`] = a.h.day === b.h.day && gap < DAY
      ? `${a.h.open} to ${a.h.close} and ${b.h.open} to ${b.h.close} overlap.`
      : `${DAYS[a.h.day]} runs past midnight until ${a.h.close}, after ${DAYS[b.h.day]} opens at ${b.h.open}.`;
  });
  return errors;
}

/** "Mon 09:00-12:00 and 13:00-17:00, Fri 18:00-02:00 (next day)". */
export function hoursText(hours: BusinessHours[], days: string[]): string {
  const say = (h: BusinessHours) => `${h.open}-${h.close}${!pastMidnight(h) ? "" : h.open === h.close ? " (24 hours)" : h.close === "00:00" ? " (midnight)" : " (next day)"}`;
  return [...new Set(hours.map((h) => h.day))]
    .map((day) => `${days[day]} ${hours.filter((h) => h.day === day).map(say).join(" and ")}`).join(", ");
}
