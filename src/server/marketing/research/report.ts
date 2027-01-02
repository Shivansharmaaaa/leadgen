import { contactRoute, type Route } from "../contact";
import { readSignals, readTrades, SIGNAL_KEYS, TRADES, type Signals } from "../signals";
import { clean, type Link } from "./html";
import { showPhone, tradeLabel, type Fact, type Facts } from "./extract";

/**
 * Turns facts into the tracker's CSV row: scores with reasons, a brief, and a
 * contact basis only where the rules in ../contact.ts already allow a route.
 * Scores follow the table in .claude/skills/find-customers/SKILL.md.
 */
export type Point = { points: number; of: number; reason: string };
export type Score = { total: number; reasons: Point[] };
export type Known = { business?: string | null; trade?: string | null; city?: string | null; country?: string | null };

/** Yes, no, or absent for unknown. "No" for booking and chat only means the HTML shows none. */
export function signalsOf(f: Facts): Signals {
  const out: Signals = {};
  if (Boolean(f.independent) !== Boolean(f.group)) out.independent = Boolean(f.independent);
  if (f.booking) out.online_booking = true;
  else if (!f.bookingClaim && !f.blindSpot) out.online_booking = false;
  if (f.chat) out.live_chat = true;
  else if (!f.chatClaim && !f.blindSpot) out.live_chat = false;
  const yes = Boolean(f.aroundTheClock || f.afterHoursService), no = Boolean(f.leaveMessage || f.emergencyInHoursOnly);
  if (yes !== no) out.after_hours = yes;
  if (f.ai) out.ai_receptionist = true;
  return out;
}

/** `listed` is the kind of business the researcher recorded: a field we have no words for is still a field. */
export function scoreFacts(f: Facts, listed?: string | null): { fit: Score; pain: Score } {
  const s = signalsOf(f);
  const p = (got: boolean, of: number, yes: string, no: string): Point => ({ points: got ? of : 0, of, reason: got ? yes : no });
  const size = f.teamSize?.value;
  // A field we do have words for, and didn't find on its site, stays unproven.
  const other = readTrades(listed ?? null).length ? "" : clean(listed ?? "", 60).replace(/^unknown$/i, "");
  const field = f.notContractor ? null : tradeLabel(f) ?? (other || null);
  // Only a home trade might serve builders and offices alone.
  const homeTrade = f.trades.some((t) => TRADES[t.value].home);
  const fit = [
    p(Boolean(field), 2, f.trades.length ? `takes calls for its work (${field})` : `recorded as ${field}, which its site wasn't checked for`, f.notContractor ? "serves or lists such businesses, doesn't do the work" : "kind of business unknown"),
    p(s.independent === true, 1, "independent by its own account", s.independent === false ? "part of a larger group" : "ownership unknown"),
    p(size !== undefined && size >= 2 && size <= 30, 1, `team of ${size}`, size === undefined ? "team size unknown" : `team of ${size} is outside 2-30`),
    p(Boolean(f.homeowners) || (Boolean(field) && !homeTrade), 1, f.homeowners ? "serves people at home" : "its kind of business serves the public", "people at home not mentioned"),
  ];
  const pain = [
    { points: 0, of: 2, reason: "reviews about missed calls not checked: its own site is no source for those" },
    p(s.after_hours === false, 1, "says nobody answers after hours", s.after_hours ? "says it works after hours" : f.leaveMessage ? "the site says both things about after hours" : "after hours unknown"),
    p(s.online_booking === false, 1, "no booking tool in the HTML, weak evidence", s.online_booking ? "already has online booking" : "booking unknown"),
    p(s.live_chat === false, 1, "no chat tool in the HTML, weak evidence", s.live_chat ? "already has website chat" : "chat unknown"),
  ];
  // It already bought what we sell, so the other gaps aren't ours to fill.
  const solved = s.ai_receptionist ? [{ points: 0, of: 5, reason: "already uses an AI receptionist, so pain is set to 0" }] : pain;
  const sum = (reasons: Point[]): Score => ({ total: reasons.reduce((n, r) => n + r.points, 0), reasons });
  return { fit: sum(fit), pain: sum(solved) };
}

/* ── who may be contacted ───────────────────────────────────────────────── */

export type Basis = { basis: string | null; why: string };

/**
 * A basis only when the site itself shows what the rule asks for. Each one is
 * read back through contactRoute, so this can't open a route the app wouldn't.
 */
export function lawfulBasis(f: Facts): Basis {
  const none = (why: string): Basis => ({ basis: null, why });
  const check = (basis: string, expected: Route["channel"]): Basis =>
    contactRoute({ country: f.country!.value, publicEmail: f.email?.value ?? null, phone: f.phone?.value ?? null, lawfulBasis: basis }).channel === expected
      ? { basis, why: "" } : none("the contact rules don't accept what the site shows");
  if (f.noSolicitation) return none("the site asks not to be solicited");
  if (!f.country) return none("the country isn't clear from the site, and the rules depend on it");
  const { country, email } = { country: f.country.value, email: f.email };
  if (country === "US") {
    if (email) return check(`US B2B email under CAN-SPAM; address published at ${email.url}`, "email");
    if (f.contactForm) return check(`contact form on site (${f.contactForm.url}); no "no solicitation" notice seen on the pages read`, "contact form");
    return none("no general email address or contact form was found");
  }
  if (country === "GB") {
    if (f.unincorporated) return none("the site mentions a sole trader or partnership, which needs consent first");
    if (!f.company) return none("nothing on the site proves it is a Ltd, PLC or LLP, so treat it as a sole trader");
    if (!email) return none("no general email address was found");
    if (!sameSite(email)) return none("the address is not on the company's own domain");
    return check(`UK incorporated per its own site: ${f.company.value} (${f.company.url}). Confirm at Companies House and write the legitimate-interest assessment first`, "email");
  }
  if (!email) return none("no general email address was found");
  // Collecting addresses by software is restricted there (PIPEDA 7.1), before CASL's own rules on writing to them.
  return none(`Canada: an address is published at ${email.url}. A person reads it there, after checking the rules on collecting and emailing it`);
}
function sameSite(email: Fact<string>): boolean {
  const host = new URL(email.url).hostname.replace(/^www\./, ""), domain = email.value.split("@")[1];
  return host === domain || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`);
}

/* ── the brief ──────────────────────────────────────────────────────────── */

const COUNTRY = { US: "the US", CA: "Canada", GB: "the UK" };
const list = (score: Score) => score.reasons.map((r) => `${r.reason} ${r.points}/${r.of}`).join("; ");

/** Worded so readSignals() in ../signals.ts reads back exactly signalsOf(). The test holds it to that. */
function paragraph(f: Facts, known: Known, pages: number): string {
  const s = signalsOf(f), { fit, pain } = scoreFacts(f, known.trade);
  const place = [known.city || f.city?.value, f.country && COUNTRY[f.country.value]].filter(Boolean).join(", ");
  const about = [
    `${tradeLabel(f) ?? (f.notContractor ? "Doesn't do the work itself" : clean(known.trade ?? "", 60) || "Kind of business unknown")}${place ? ` in ${place}` : ", place unknown"}.`,
    f.services.length ? `Services: ${f.services.map((x) => x.value).join(", ")}.` : "",
    f.independent ? "Says it is family-owned or independent." : "",
    f.group ? "Looks like a member of a larger group." : "",
    f.locations ? `Says it has ${f.locations.value} locations.` : f.addresses ? `${f.addresses.value} address${f.addresses.value === 1 ? "" : "es"} published.` : "",
    f.hours ? `Hours: ${f.hours.value.text}.` : "Hours unknown.",
    f.aroundTheClock ? "Claims 24/7 cover; the site can't show who answers." : f.afterHoursService ? "Offers after-hours service; the site can't show who answers." : f.emergency ? "Offers emergency service, times not stated." : "",
    f.leaveMessage ? "After hours, leave a message." : "",
    f.emergencyInHoursOnly ? "Its emergency service is during business hours." : "",
    f.callToBook ? "Asks people to call to book." : "",
    f.hiring ? `Hiring for the front desk (${f.hiring.value}).` : "",
  ];
  const unsure = f.blindSpot ?? "the page offers it in words, but no product was recognised";
  const tools = [
    f.ai ? `It already has an AI receptionist, going by ${f.ai.value}.` : "",
    f.booking ? `Has an online scheduler in page source (${f.booking.value}).` : s.online_booking === false ? "There is no online booking in the HTML." : `Online booking not confirmed: ${f.bookingClaim ? "the page offers it in words, but no product was recognised" : unsure}.`,
    f.chat ? `It has website chat (${f.chat.value}).` : s.live_chat === false ? "There is no live chat in the HTML." : `Website chat not confirmed: ${f.chatClaim ? "the page offers it in words, but no product was recognised" : unsure}.`,
    s.online_booking === false || s.live_chat === false ? "That is weak evidence: a script can load a tool later, so open the site before saying it." : "",
  ];
  return [...about, `Fit ${fit.total}/5: ${list(fit)}.`, `Pain ${pain.total}/5: ${list(pain)}.`, ...tools, `Read ${pages} page${pages === 1 ? "" : "s"} of its own site.`].filter(Boolean).join(" ");
}

/** Every fact with its page and the words that show it. */
export function evidenceLines(f: Facts): { label: string; url: string; snippet: string }[] {
  const out: { label: string; url: string; snippet: string }[] = [];
  const add = (label: string, x: Fact<unknown> | null) => { if (x) out.push({ label, url: x.url, snippet: x.snippet }); };
  add("already has an AI receptionist", f.ai); add("leave a message", f.leaveMessage); add("emergencies in office hours only", f.emergencyInHoursOnly);
  add("24/7 claim", f.aroundTheClock); add("after-hours claim", f.afterHoursService); add("emergency claim", f.emergency);
  add("booking tool", f.booking); add("booking offered", f.bookingClaim); add("chat tool", f.chat); add("chat offered", f.chatClaim);
  add("hiring for the front desk", f.hiring); add("call to book", f.callToBook); add("independent", f.independent); add("group", f.group);
  for (const t of f.trades) add(`trade ${t.value}`, t);
  add("doesn't do the work", f.notContractor); add("homeowners", f.homeowners); add("team size", f.teamSize); add("hours", f.hours);
  add("locations", f.locations); add("address", f.addresses); add("city", f.city); add("country", f.country); add("phone", f.phone); add("email", f.email);
  add("contact form", f.contactForm); add("no solicitation", f.noSolicitation); add("company", f.company); add("sole trader or partnership", f.unincorporated); add("name", f.name);
  for (const s of f.services) add(`service: ${s.value}`, s);
  return out;
}

export const COLUMNS = ["date", "business", "trade", "city", "country", "website", "public_email", "public_phone", "fit", "pain", "evidence", "evidence_urls", "contact_basis", "status", "draft", "reply", "next_action", "why_now", "brief", "evidence_detail"] as const;
export type Row = Record<(typeof COLUMNS)[number], string>;

/** The importer keeps 2,000 characters. */
const MAX_EVIDENCE = 1950;

/** Canadian addresses stay on the site they were published on, and out of every quote taken from it. */
function withoutEmail(f: Facts): Facts {
  const address = f.email!.value.toLowerCase();
  return JSON.parse(JSON.stringify({ ...f, email: null }), (_, v) =>
    (typeof v === "string" && v.toLowerCase().includes(address) ? v.replace(/\S+@\S+/g, "[address on the page]") : v)) as Facts;
}

export function toRow(found: Facts, website: string, pages: number, known: Known = {}, now = new Date()): Row {
  const { basis, why } = lawfulBasis(found);
  const canada = found.country ? found.country.value === "CA" : /^(?:ca|canada)$/i.test(known.country ?? "") || /\.ca$/i.test(new URL(website).hostname);
  const f = canada && found.email ? withoutEmail(found) : found;
  const { fit, pain } = scoreFacts(f, known.trade), date = now.toISOString().slice(0, 10);
  const name = clean(known.business || f.name?.value || new URL(website).hostname.replace(/^www\./, ""), 100);
  const lines = evidenceLines(f), text = paragraph(f, known, pages);

  // Quotes are a stranger's words. One that would change what the tracker reads from this text stays out of it.
  const meaning = (t: string) => { const s = readSignals(t); return SIGNAL_KEYS.map((k) => s[k]).join(); };
  let evidence = text;
  for (const l of lines.filter((l) => !/^(?:name|service|country|city)/.test(l.label))) {
    const longer = `${evidence}${evidence === text ? " Quotes: " : "; "}${l.label}: "${l.snippet.replace(/"/g, "'").slice(0, 120)}"`;
    if (longer.length <= MAX_EVIDENCE && meaning(longer) === meaning(text)) evidence = longer;
  }
  const why_now = [
    f.hiring ? `hiring_front_desk ${date} ${f.hiring.url} ${clean(f.hiring.value, 60)}` : "",
    f.hours?.value.closedEvenings && !f.aroundTheClock && !f.afterHoursService && !f.emergency ? `closed_evenings ${date} ${f.hours.url} ${f.hours.value.text.slice(0, 120)}` : "",
  ].filter(Boolean).join("\n");
  return {
    date, business: name, trade: tradeLabel(f) ?? (clean(known.trade ?? "", 60) || "unknown"), city: clean(known.city || f.city?.value || "unknown", 60),
    country: f.country?.value ?? (clean(known.country ?? "", 20) || "unknown"), website,
    public_email: f.email?.value ?? "unknown", public_phone: f.phone ? showPhone(f.phone.value) : "unknown",
    fit: String(fit.total), pain: String(pain.total), evidence,
    evidence_urls: [...new Set(lines.map((l) => l.url))].slice(0, 8).join(" | ") || website,
    contact_basis: basis ?? "none yet", status: "researched", draft: "", reply: "",
    next_action: [basis ? "A person reads the site, then decides whether to pitch" : `Don't contact yet: ${why}`, f.emailNote ?? "", f.ai ? "Low priority: already uses an AI receptionist" : ""].filter(Boolean).join(". "),
    why_now, brief: `${name}: ${text}`, evidence_detail: lines.map((l) => `${l.label} | ${l.url} | ${l.snippet}`).join("\n"),
  };
}

/* ── writing CSV ────────────────────────────────────────────────────────── */

/** A cell that a spreadsheet would run as a formula gets a leading apostrophe. */
export const cell = (v: string): string => `"${(/^\s*[=+\-@＝＋－＠|%]|^[\t\r\n]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
export const toCsv = (rows: Partial<Record<string, string>>[], columns: readonly string[] = COLUMNS): string =>
  `${[columns.join(","), ...rows.map((r) => columns.map((c) => cell(r[c] ?? "")).join(","))].join("\n")}\n`;

/** Strongest first. One with an AI receptionist stays on the list, last. */
export const ranked = (rows: Row[]): Row[] => {
  const key = (r: Row) => (readSignals(r.evidence).ai_receptionist ? -100 : 0) + Number(r.fit) + Number(r.pain);
  return [...rows].sort((a, b) => key(b) - key(a) || a.business.localeCompare(b.business));
};

/* ── which pages to read ────────────────────────────────────────────────── */

const KINDS = [
  ["contact", /\bcontact\b|\bget in touch\b/i],
  ["booking", /\bbook\b|\bbooking\b|\bschedul(?:e|ing)\b|\bappointments?\b|\brequest (?:service|a? ?quote|an? estimate)\b/i],
  ["about", /\babout\b|\bour (?:story|company)\b|\bmeet (?:our|the) team\b|\bwho we are\b/i],
  ["careers", /\bcareers?\b|\bjobs?\b|\bjoin (?:our|the) team\b|\bhiring\b|\bemployment\b|\bvacanc/i],
  ["services", /\bservices?\b|\bwhat we do\b/i],
  ["emergency", /\bemergency\b|\bafter hours\b/i],
  ["locations", /\blocations\b|\bbranches\b|\bour offices\b/i],
] as const;
const NOT_PAGES = /\.(?:pdf|jpe?g|png|gif|webp|svg|docx?|xlsx?|zip|mp4|xml|ics)$|\/(?:blog|news|tag|category|wp-admin|wp-login|cart|checkout|login|log-in|signin|account|feed|cdn-cgi)(?:\/|$)|\/20\d\d\//i;

/** One page of each useful kind, the shortest address first: /contact before /contact/old-form. */
export function pickPages(links: Link[], home: string, within: (u: URL) => boolean, max: number) {
  const open = links.flatMap((l) => {
    const u = new URL(l.href);
    if (!/^https?:$/.test(u.protocol) || !within(u) || NOT_PAGES.test(u.pathname) || u.pathname === "/" || u.search.length > 60) return [];
    u.hash = "";
    return u.href === home ? [] : [{ url: u.href, path: u.pathname.replace(/[-_/.+]+/g, " "), text: l.text }];
  });
  const picked: { url: string; kind: (typeof KINDS)[number][0] }[] = [];
  for (const [kind, re] of KINDS) {
    const fits = open.filter((o) => !picked.some((p) => p.url === o.url) && (re.test(o.path) || (o.text.length < 40 && re.test(o.text))));
    const best = fits.sort((a, b) => Number(re.test(b.path)) - Number(re.test(a.path)) || a.url.length - b.url.length)[0];
    if (best) picked.push({ url: best.url, kind });
  }
  return picked.slice(0, max);
}
