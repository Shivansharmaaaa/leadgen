import { normalizeEmail, normalizePhone } from "@/server/core/phone";
import { TRADES, TRADE_KEYS, type TradeKey } from "../signals";
import { clean, entities, type Page } from "./html";
import { findWidgets } from "./widgets";

/**
 * Facts a business states on its own site, found by fixed rules.
 *
 * Every fact carries the page it came from and the words that show it. A fact
 * that isn't found is null, which means unknown, never "no". Page text is
 * untrusted: it is only ever matched and quoted, and every pattern below has
 * bounded repeats so a hostile page can't make one slow.
 */
export type Fact<T = true> = { value: T; url: string; snippet: string };
export type Hours = { text: string; closedEvenings: boolean };
export type PageKind = "home" | "contact" | "booking" | "services" | "about" | "careers" | "locations" | "emergency";
export type SitePage = Page & { kind: PageKind };

export type Facts = {
  name: Fact<string> | null;
  trades: Fact<TradeKey>[];
  /** Sells to such businesses, lists them or trains them, rather than doing the work. */
  notContractor: Fact | null;
  services: Fact<string>[];
  homeowners: Fact | null;
  independent: Fact | null;
  group: Fact | null;
  teamSize: Fact<number> | null;
  hours: Fact<Hours> | null;
  aroundTheClock: Fact | null;
  emergency: Fact | null;
  afterHoursService: Fact | null;
  emergencyInHoursOnly: Fact | null;
  leaveMessage: Fact | null;
  callToBook: Fact | null;
  booking: Fact<string> | null;
  /** A "book online" promise with no product we recognise behind it. */
  bookingClaim: Fact | null;
  chat: Fact<string> | null;
  chatClaim: Fact | null;
  ai: Fact<string> | null;
  contactForm: Fact | null;
  phone: Fact<string> | null;
  email: Fact<string> | null;
  /** Why an address on the page was left out. */
  emailNote: string | null;
  noSolicitation: Fact | null;
  country: Fact<"US" | "CA" | "GB"> | null;
  city: Fact<string> | null;
  addresses: Fact<number> | null;
  locations: Fact<number> | null;
  hiring: Fact<string> | null;
  company: Fact<string> | null;
  unincorporated: Fact | null;
  /** Why "not in the HTML" can't be read as "not there", if it can't. */
  blindSpot: string | null;
};

/* ── finding and quoting ────────────────────────────────────────────────── */

const quote = (s: string, at: number, length: number) => {
  const from = Math.max(0, at - 70), to = Math.min(s.length, at + length + 70);
  return clean(`${from > 0 ? "…" : ""}${s.slice(from, to)}${to < s.length ? "…" : ""}`, 220);
};
/** The same line only, `n` characters each way. */
const before = (s: string, at: number, n: number) => s.slice(Math.max(0, at - n, s.lastIndexOf("\n", at - 1) + 1), at);
const after = (s: string, at: number, n: number) => s.slice(at, at + n).split("\n", 1)[0];
const NEGATED = /\b(?:no|not|never|without|don['’]?t|doesn['’]?t|isn['’]?t|aren['’]?t|cannot|can['’]?t|unable)\b[^.!?]{0,40}$/i;

type Test = (m: RegExpExecArray, text: string) => boolean;
function first(pages: SitePage[], re: RegExp, ok: Test = () => true): (Fact & { match: RegExpExecArray }) | null {
  for (const p of pages) {
    const g = new RegExp(re.source, [...new Set(`${re.flags}g`)].join(""));
    for (let m = g.exec(p.text), n = 0; m && n < 500; m = g.exec(p.text), n++) {
      if (ok(m, p.text)) return { value: true, url: p.url, snippet: quote(p.text, m.index, m[0].length), match: m };
      if (!m[0]) g.lastIndex++;
    }
  }
  return null;
}
const fact = (f: ReturnType<typeof first>): Fact | null => f && { value: true, url: f.url, snippet: f.snippet };
const plain: Test = (m, t) => !NEGATED.test(before(t, m.index, 60));

/* ── structured data ────────────────────────────────────────────────────── */

const BUSINESS = /^(?:LocalBusiness|HomeAndConstructionBusiness|Plumber|HVACBusiness|Electrician|RoofingContractor|GeneralContractor|ProfessionalService|EmergencyService|AutoRepair|AutoBodyShop|AutomotiveBusiness|RealEstateAgent|HairSalon|BeautySalon|NailSalon|HealthAndBeautyBusiness|MovingCompany)$/;
const str = (v: unknown, max = 200) => (typeof v === "string" || typeof v === "number" ? clean(entities(String(v).slice(0, 5000)), max) : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const typesOf = (d: Record<string, unknown>) => list(d["@type"]).map((t) => str(t).replace(/^https?:\/\/schema\.org\//, ""));
type Business = { page: SitePage; types: string[]; d: Record<string, unknown>; address: Record<string, unknown> | null };
const businesses = (pages: SitePage[]): Business[] => pages.flatMap((page) => page.data.flatMap((d) => {
  const types = typesOf(d), address = list(d.address)[0];
  return types.some((t) => BUSINESS.test(t)) ? [{ page, types, d, address: address && typeof address === "object" ? address as Record<string, unknown> : null }] : [];
}));

/* ── what they do ───────────────────────────────────────────────────────── */

/** The store's own trade names, by phrases that mean the trade and not a nearby word. */
const TRADE_WORDS: Record<TradeKey, { re: RegExp; type: string }> = {
  hvac: { re: /\bhvac\b|\bair[- ]?condition(?:ing|er)|\bfurnaces?\b|\bheat pumps?\b|\bheating (?:and|&|\+) (?:cooling|air)\b|\bcentral heating\b|\bgas (?:safe )?engineers?\b|\bboilers? (?:repair|install|servic|replace)/i, type: "HVACBusiness" },
  plumbing: { re: /\bplumb(?:er|ers|ing)\b/i, type: "Plumber" },
  electrical: { re: /\belectricians?\b|\belectrical (?:contract|servic|repair|install|work|compan)|\brewir(?:e|ing)\b/i, type: "Electrician" },
  roofing: { re: /\broof(?:er|ers|ing)\b|\broof (?:repair|replace|install)/i, type: "RoofingContractor" },
  garage: { re: /\bgarage doors?\b/i, type: "" },
  car_repair: { re: /\b(?:car|auto|vehicle|brake|engine) repairs?\b|\b(?:car|vehicle) servicing\b|\bauto body\b|\bMOT (?:tests?|testing|cent(?:re|er)|station)\b|\b(?:car|auto) mechanics?\b/i, type: "AutoRepair" },
  lettings: { re: /\b(?:letting|estate) agen(?:ts?|cy)\b|\bproperty management (?:company|services?)\b|\brealtors?\b|\breal estate (?:agents?|agency|brokers?|brokerage)\b/i, type: "RealEstateAgent" },
  pets: { re: /\b(?:dog|pet|cat) (?:groom(?:ers?|ing)|boarding|sitt(?:ers?|ing)|walk(?:ers?|ing)|day ?care)\b|\bkennels\b|\bcattery\b/i, type: "" },
  salon: { re: /\b(?:hair|beauty|nail) (?:salons?|studios?|bars?)\b|\bhairdress(?:ers?|ing)\b|\bhair ?stylists?\b|\bbarber(?: ?shop|s)?\b/i, type: "HairSalon" },
  removals: { re: /\b(?:house|home|office|domestic) removals\b|\bremovals (?:company|firm|services?)\b|\bmoving (?:company|companies)\b|\b(?:local|professional|long[- ]distance) movers\b/i, type: "MovingCompany" },
  cleaning: { re: /\b(?:house|home|domestic|office|commercial|carpet|window|end of tenancy|move[- ]out) clean(?:ers?|ing)\b|\bmaid services?\b|\blandscap(?:ers?|ing)\b|\blawn (?:care|mowing)\b|\bgardeners\b/i, type: "" },
};
const NOT_CONTRACTOR = /\b(?:marketing|advertising|seo|web ?design|software|apps?|answering service|leads?|lead generation|websites?) (?:agency |company |services? |solutions? |platform )?(?:for|to help)\s(?:[\w&,-]{1,20}\s){0,5}(?:plumb|hvac|electric|roof|contractors|trades|garage|home service|salons|barbers|groomers|movers|estate agents|letting agents|realtors|cleaners|small business)|\b(?:wholesale|distributors?|supply house|trade counter)\b|\b(?:compare|get) (?:free )?quotes from (?:local|trusted|vetted|several|multiple|up to)|\bfind (?:a|an|the best|local|trusted|vetted) (?:[\w-]{1,15}\s){0,3}(?:plumb|electric|roof|contractor|trades)|\b(?:plumbing|hvac|electrical|roofing|trade) (?:school|training|courses?|magazine|news)\b|\bmanufacturers? of\b/i;
const SERVICES = ["brake repair", "oil change", "wheel alignment", "tenant find", "property management", "nail trim", "dog boarding", "balayage", "hair extensions", "packing service", "deep cleaning", "lawn mowing", "drain cleaning", "leak detection", "leak repair", "water heater", "sewer line", "repiping", "sump pump", "toilet repair", "water softener", "bathroom remodel",
  "ac repair", "air conditioning repair", "ac installation", "furnace repair", "furnace installation", "heat pump", "duct cleaning", "boiler repair", "boiler installation", "boiler service", "central heating", "power flushing",
  "rewiring", "panel upgrade", "ev charger", "generator", "lighting installation", "fuse board", "roof repair", "roof replacement", "gutter", "garage door repair", "garage door installation", "spring replacement"];

function readTrade(pages: SitePage[], biz: Business[]): Pick<Facts, "trades" | "notContractor"> {
  const home = pages[0];
  const loud = [home.title, home.description, ...home.headings.slice(0, 6)];
  const host = new URL(home.url).hostname;
  for (const line of loud.slice(0, 4)) {
    const m = NOT_CONTRACTOR.exec(line);
    if (m) return { trades: [], notContractor: { value: true, url: home.url, snippet: quote(line, m.index, m[0].length) } };
  }
  const trades: Fact<TradeKey>[] = [];
  for (const key of TRADE_KEYS) {
    const { re, type } = TRADE_WORDS[key];
    const typed = type && biz.find((b) => b.types.includes(type));
    const line = loud.find((l) => re.test(l));
    if (line) trades.push({ value: key, url: home.url, snippet: quote(line, re.exec(line)!.index, 10) });
    else if (typed) trades.push({ value: key, url: typed.page.url, snippet: `structured data: type ${type}` });
    else {
      const all = [...home.text.matchAll(new RegExp(re.source, "gi"))];
      // Once or twice is a mention: an electrician who says "we work with your plumber".
      if (all.length >= 4 || (all.length >= 2 && re.test(host.replace(/[-.]/g, " ")))) trades.push({ value: key, url: home.url, snippet: quote(home.text, all[0].index, all[0][0].length) });
    }
  }
  return { trades, notContractor: null };
}

/* ── hours ──────────────────────────────────────────────────────────────── */

const DAY = "(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?s?\\b\\.?|weekdays\\b|weekends?\\b";
const TIME = "\\d{1,2}(?:[:.]\\d{2})?\\s?(?:[ap]\\.?\\s?m\\b\\.?)?|noon|midnight";
const SEP = "\\s{0,3}(?:-|–|—|to|through|thru|until|till)\\s{0,3}";
const RANGE = new RegExp(`\\b(${DAY})(?:\\s{0,3}(?:-|–|—|to|through|thru|until|&|and|,|/)\\s{0,3}(${DAY}))?\\s{0,3}(?:[:|,–—-]|from|\\()?\\s{0,3}(?:(closed)\\b|(open 24\\b|24 ?h(?:ou)?rs?\\b|24 ?/ ?7\\b)|(${TIME})${SEP}(${TIME}))`, "gi");

/** Minutes after midnight, or null for something that isn't a time. */
function minutes(raw: string): { at: number; meridiem: boolean } | null {
  if (/noon/i.test(raw)) return { at: 720, meridiem: true };
  if (/midnight/i.test(raw)) return { at: 1440, meridiem: true };
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s?([ap])?/i.exec(raw.trim());
  if (!m || Number(m[1]) > 24 || Number(m[2] ?? 0) > 59) return null;
  const hour = Number(m[1]);
  if (m[3]) return hour > 12 ? null : { at: ((hour % 12) + (m[3].toLowerCase() === "p" ? 12 : 0)) * 60 + Number(m[2] ?? 0), meridiem: true };
  return { at: hour * 60 + Number(m[2] ?? 0), meridiem: false };
}
const EVENING = 18 * 60 + 30;
const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

type Range = { text: string; key: string; until: number | null };
/** Evenings are closed only when every range that names a time ends by 6:30pm. */
function hoursFrom(ranges: Range[], url: string, snippet: string): Fact<Hours> | null {
  const unique = ranges.filter((r, i) => ranges.findIndex((o) => o.key === r.key) === i).slice(0, 7);
  if (!unique.some((r) => r.until !== null)) return null;
  return { value: { text: unique.map((r) => r.text).join(", "), closedEvenings: unique.every((r) => r.until === null || r.until <= EVENING) }, url, snippet };
}

function readHours(pages: SitePage[], biz: Business[]): Fact<Hours> | null {
  for (const p of pages) {
    const ranges: Range[] = [];
    let at = 0, length = 0;
    for (const m of p.text.matchAll(RANGE)) {
      const days = [m[1], m[2]].filter(Boolean).map((d) => d[0].toUpperCase() + d.slice(1).toLowerCase().replace(/\.$/, "")).join("-");
      let until: number | null = null, text = `${days} closed`;
      if (m[4]) { until = 1440; text = `${days} 24 hours`; }
      else if (m[5]) {
        const a = minutes(m[5]), b = minutes(m[6]);
        // "Sat 3 - 4" could be a date or a score. Bare numbers need a run of days.
        if (!a || !b || (!a.meridiem && !b.meridiem && !m[2] && !/[:.]/.test(m[5] + m[6]))) continue;
        until = b.at;
        if (!b.meridiem && b.at <= a.at) until += 720;
        if (until < a.at && b.meridiem) until += 1440;
        text = `${days} ${clean(m[5])}-${clean(m[6])}`;
      }
      if (!ranges.length) { at = m.index; length = m[0].length; }
      ranges.push({ text, key: days.toLowerCase(), until });
    }
    const found = hoursFrom(ranges, p.url, quote(p.text, at, length));
    if (found) return found;
  }
  for (const b of biz) {
    const ranges: Range[] = [];
    for (const raw of list(b.d.openingHours)) {
      for (const m of str(raw, 400).matchAll(/\b((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s?[-,]\s?(?:Mo|Tu|We|Th|Fr|Sa|Su)){0,6})\s(\d{1,2}:\d{2})\s?-\s?(\d{1,2}:\d{2})/g)) {
        const until = minutes(m[3])!;
        if (until) ranges.push({ text: `${m[1]} ${m[2]}-${m[3]}`, key: m[1], until: until.at === 0 || until.at < (minutes(m[2])?.at ?? 0) ? 1440 : until.at });
      }
    }
    for (const spec of list(b.d.openingHoursSpecification)) {
      const s = spec as Record<string, unknown>, opens = str(s?.opens).slice(0, 5), closes = str(s?.closes).slice(0, 5);
      if (!/^\d{2}:\d{2}$/.test(opens) || !/^\d{2}:\d{2}$/.test(closes)) continue;
      const days = list(s.dayOfWeek).map((d) => str(typeof d === "object" && d ? (d as { name?: unknown }).name : d).replace(/^.*\//, "").slice(0, 3)).filter((d) => DAY_KEYS.includes(d.toLowerCase()));
      // 00:00 to 00:00 is how some sites write "closed" and others "all day", so it says nothing.
      if (!days.length || opens === closes) continue;
      const until = minutes(closes)!.at;
      ranges.push({ text: `${days.length > 2 ? `${days[0]}-${days.at(-1)}` : days.join(", ")} ${opens}-${closes}`, key: days.join(), until: until < minutes(opens)!.at ? 1440 : until });
    }
    const found = hoursFrom(ranges, b.page.url, `structured data: ${ranges.map((r) => r.text).join(", ").slice(0, 180)}`);
    if (found) return found;
  }
  return null;
}

/* ── phone and email ────────────────────────────────────────────────────── */

type Country = "US" | "CA" | "GB";
/** E.164 if it is a plausible US, Canadian or UK number. Nothing is completed or corrected. */
function phoneOf(raw: string, country: Country | null): string | null {
  const text = raw.replace(/\(0\)/, "").trim(), digits = text.replace(/\D/g, "");
  const gb = /^\+?\s?44/.test(text) || (/^0[1-9]/.test(digits) && (digits.length === 10 || digits.length === 11));
  if (gb && country !== "US" && country !== "CA") {
    const n = normalizePhone(digits, "GB");
    return n && /^\+44[1-9]\d{8,9}$/.test(n) ? n : null;
  }
  if (country === "GB") return null;
  const n = normalizePhone(digits, "US");
  return n && /^\+1[2-9]\d\d[2-9]\d{6}$/.test(n) && !/^\+1(\d)\1{9}$/.test(n) ? n : null;
}
/** National form: readable, and it never starts with the "+" a spreadsheet takes for a formula. */
export const showPhone = (e164: string) => e164.startsWith("+44") ? `0${e164.slice(3)}` : `(${e164.slice(2, 5)}) ${e164.slice(5, 8)}-${e164.slice(8)}`;
const PHONE_TEXT = /(?<![\d.+/-])(?:\+?1[ .-]{0,2})?\(?[2-9]\d{2}\)?[ .–-]{0,3}[2-9]\d{2}[ .–-]{1,3}\d{4}(?![\d-])|(?<![\d.+/-])(?:\+44[ -]?(?:\(0\)[ -]?)?|\(?0)[1-9]\d{1,4}\)?[ -]?\d{3,4}[ -]?\d{3,4}(?![\d-])/g;

function readPhone(pages: SitePage[], biz: Business[], country: Country | null): Fact<string> | null {
  const seen = new Map<string, { score: number; fact: Fact<string> }>();
  const count = (raw: string, weight: number, url: string, snippet: string) => {
    const n = phoneOf(raw, country);
    if (!n) return;
    const old = seen.get(n) ?? { score: 0, fact: { value: n, url, snippet } };
    old.score += weight;
    seen.set(n, old);
  };
  for (const p of pages) {
    for (const l of p.links) if (/^tel:/i.test(l.href)) count(safeDecode(l.href.slice(4)).split(/[;,x]/i)[0], 3, p.url, `link to call ${clean(safeDecode(l.href.slice(4)), 30)}${l.text ? `: ${l.text}` : ""}`);
    for (const m of [...p.text.matchAll(PHONE_TEXT)].slice(0, 200)) {
      if (!/\b(?:fax|f)\b\s{0,2}[:.#]?\s{0,3}$/i.test(before(p.text, m.index, 12))) count(m[0], 2, p.url, quote(p.text, m.index, m[0].length));
    }
  }
  for (const b of biz) count(str(b.d.telephone, 40), 1, b.page.url, `structured data: telephone ${str(b.d.telephone, 40)}`);
  return [...seen.values()].sort((a, b) => b.score - a.score)[0]?.fact ?? null;
}
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

const EMAIL_TEXT = /(?<![a-z0-9._%+-])[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,4}/gi;
/** A general inbox that deals with customers. */
export const ROLE_INBOX = /^(?:info|generalinfo|general|mainoffice|office|contact|contactus|hello|enquir(?:y|ies)|inquir(?:y|ies)|service|services|support|sales|admin|mail|help|dispatch|bookings?|schedul(?:e|ing)|customerservice|customercare|reception|quotes?|estimates?|team)$/i;
const WRONG_INBOX = /^(?:jobs?|careers?|hr|recruit\w*|resumes?|cv|privacy|legal|gdpr|dpo|abuse|postmaster|webmaster|noreply|no-reply|donotreply|press|media|accounts?|accounting|billing|payables?)$/i;
const PLACEHOLDER = /(?:^|\.)(?:example|invalid)$|^(?:example|domain|yourdomain|email|company|mysite|website|sentry|wixpress|godaddy)\.(?:com|net|org|io)$|\.(?:png|jpe?g|gif|webp|svg|js|css)$/i;
const FREE_MAIL = /^(?:gmail|yahoo|hotmail|outlook|live|aol|icloud|msn|btinternet|btconnect|comcast|sbcglobal|att|verizon|shaw|rogers|telus|googlemail|ymail|sky|virginmedia|talktalk)\.[a-z.]{2,6}$/i;

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
/** Words that tell this business apart: its name and domain, minus the trade words every rival shares. */
const COMMON = new Set(["the", "and", "ltd", "limited", "llc", "inc", "plc", "llp", "company", "services", "service", "plumbing", "plumber", "plumbers", "heating", "cooling", "air", "electric", "electrical", "electricians", "roofing", "garage", "door", "doors", "hvac", "gas", "home", "com", "www", "conditioning"]);

function readEmail(pages: SitePage[], name: string): Pick<Facts, "email" | "emailNote"> {
  const host = new URL(pages[0].url).hostname.replace(/^www\./, "");
  const own = (domain: string) => domain === host || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`);
  const business = `${host.split(".")[0]}${words(name).join("")}`.replace(/[^a-z0-9]/g, "");
  const distinct = words(name).filter((w) => !COMMON.has(w) && w.length > 3);
  const seen = new Map<string, Fact<string>>();
  for (const p of pages) {
    for (const l of p.links) {
      const to = /^mailto:/i.test(l.href) ? normalizeEmail(safeDecode(l.href.slice(7)).split("?")[0].split(",")[0]) : null;
      if (to && !seen.has(to)) seen.set(to, { value: to, url: p.url, snippet: `link to email ${clean(to, 80)}${l.text ? `: ${l.text}` : ""}` });
    }
    for (const m of [...p.text.matchAll(EMAIL_TEXT)].slice(0, 100)) {
      const e = normalizeEmail(m[0]);
      if (e && !seen.has(e)) seen.set(e, { value: e, url: p.url, snippet: quote(p.text, m.index, m[0].length) });
    }
  }
  let note: string | null = pages.some((p) => p.hiddenEmail) ? "The site hides an email address from bots, so it was left alone" : null;
  let best: { rank: number; fact: Fact<string> } | null = null;
  for (const f of seen.values()) {
    const [local, domain] = f.value.split("@");
    if (!/^[a-z0-9._%+-]{1,64}$/.test(local) || PLACEHOLDER.test(domain) || WRONG_INBOX.test(local)) continue;
    const named = local.length > 3 && (business.includes(local.replace(/[^a-z0-9]/g, "")) || distinct.some((w) => local.includes(w)));
    const role = ROLE_INBOX.test(local.replace(/[._-]/g, ""));
    if (!own(domain) && !FREE_MAIL.test(domain)) { note ??= "An address on another company's domain was left out"; continue; }
    // firstname@ is a person's. The site published it, but we don't collect those.
    if (!named && !(role && own(domain))) { note = "An address that may be one person's was left out"; continue; }
    const rank = (own(domain) ? 2 : 0) + (role ? 1 : 0);
    if (!best || rank > best.rank) best = { rank, fact: f };
  }
  return best ? { email: best.fact, emailNote: null } : { email: null, emailNote: note };
}

/* ── where ──────────────────────────────────────────────────────────────── */

const STATES = "A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]";
const PROVINCES = "AB|BC|MB|N[BLST]|ON|PE|QC|SK|YT|Alberta|British Columbia|Manitoba|Ontario|Quebec|Québec|Saskatchewan|Nova Scotia|New Brunswick";
const US_PLACE = new RegExp(`(?:,|\\s)\\s{0,2}(?:${STATES})\\.?,?\\s{1,3}(\\d{5})(?:-\\d{4})?\\b`, "g");
const CA_PLACE = new RegExp(`\\b(?:${PROVINCES})\\b[.,]?\\s{0,3}(?:,\\s{0,2}Canada,?\\s{0,2})?([ABCEGHJ-NPR-TVXY]\\d[A-Z] ?\\d[A-Z]\\d)\\b`, "g");
const UK_PLACE = /\b((?:[A-PR-UWYZ]\d[A-HJKPSTUW\d]?|[A-PR-UWYZ][A-HK-Y]\d[ABEHMNPRVWXY\d]?) \d[ABD-HJLNP-UW-Z]{2})\b/g;
const STREET = /(?:^|[\s,])(\d{1,6}[a-z]?)[ ,]{1,2}[A-Za-z0-9][^\n]{2,90}$/i;
const STREET_WORD = /\b(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|blvd|boulevard|highway|hwy|suite|ste|unit|way|court|ct|parkway|pkwy|place|pl|circle|cir|north|south|east|west|po box|floor)\b/i;

function readPlace(pages: SitePage[], biz: Business[]): Pick<Facts, "country" | "city" | "addresses"> {
  const home = pages[0], tld = new URL(home.url).hostname.split(".").pop();
  const votes: Record<Country, Fact<Country>[]> = { US: [], CA: [], GB: [] };
  const sites = new Map<string, { url: string; snippet: string }>();
  const towns: Fact<string>[] = [];
  const all = pages.map((p) => p.text).join("\n");
  const british = tld === "uk" || /\+44|\bunited kingdom\b|\bU\.?K\.?\b|\bEngland\b|\bScotland\b|\bWales\b|\bNorthern Ireland\b/.test(all) || /\bLtd\b/.test(all);

  for (const p of pages) {
    const flat = p.text.replace(/\n/g, ", ");
    for (const [country, re] of [["US", US_PLACE], ["CA", CA_PLACE], ["GB", UK_PLACE]] as const) {
      if (country === "GB" && !british) continue;
      for (const m of [...flat.matchAll(re)].slice(0, 200)) {
        const snippet = quote(flat, m.index, m[0].length), lead = flat.slice(Math.max(0, m.index - 110), m.index);
        const street = STREET.exec(lead);
        // "serving Dayton, OH 45402" is a place they work. A street number makes it an address.
        if (street) sites.set(`${country}${m[1].replace(" ", "")}${country === "US" ? street[1] : ""}`, { url: p.url, snippet });
        votes[country].push({ value: country, url: p.url, snippet });
        if (street && country !== "GB") {
          const name = clean(lead.slice(lead.replace(/[,\s]+$/, "").lastIndexOf(",") + 1).replace(/[,\s]+$/, ""));
          if (/^[A-Z][A-Za-z.' -]{2,28}$/.test(name) && !STREET_WORD.test(name)) towns.push({ value: name, url: p.url, snippet });
        }
      }
    }
  }
  for (const b of biz) {
    if (!b.address) continue;
    const raw = b.address.addressCountry, c = str(raw && typeof raw === "object" ? (raw as { name?: unknown }).name : raw).toUpperCase().replace(/\./g, "");
    const country = /^(?:US|USA|UNITED STATES.*)$/.test(c) ? "US" : /^(?:CA|CAN|CANADA)$/.test(c) ? "CA" : /^(?:GB|UK|GBR|UNITED KINGDOM|ENGLAND|SCOTLAND|WALES)$/.test(c) ? "GB" : null;
    if (country) votes[country].push({ value: country, url: b.page.url, snippet: `structured data: country ${clean(c, 40)}` });
    const town = str(b.address.addressLocality, 60), zip = str(b.address.postalCode, 12), road = str(b.address.streetAddress, 120);
    if (/^[\p{L}][\p{L}.' -]{1,40}$/u.test(town)) towns.push({ value: town, url: b.page.url, snippet: `structured data: town ${town}` });
    if (road && zip && ![...sites.keys()].some((k) => k.includes(zip.replace(/\s|-\d+$/g, "")))) sites.set(`data${zip}`, { url: b.page.url, snippet: `structured data: ${road}, ${zip}` });
  }
  if (tld === "uk") votes.GB.push({ value: "GB", url: home.url, snippet: "the site's address ends in .uk" });
  // .ca needs a Canadian presence to register.
  if (tld === "ca") votes.CA.push({ value: "CA", url: home.url, snippet: "the site's address ends in .ca" });

  const named = (["US", "CA", "GB"] as const).filter((c) => votes[c].length);
  const one = [...sites.values()][0];
  // Offices in several towns: take the one the home page is about, or leave it to a person.
  const loud = [home.title, ...home.headings.slice(0, 3), home.description].join(" ").toLowerCase();
  const different = new Set(towns.map((t) => t.value.toLowerCase()));
  const spoken = [...different].filter((t) => loud.includes(t));
  const pick = different.size === 1 ? towns[0].value.toLowerCase() : spoken.length === 1 ? spoken[0] : null;
  const city = towns.find((t) => t.value.toLowerCase() === pick) ?? null;
  return {
    // Two countries on one site is a question for a person, and the contact rules depend on the answer.
    country: named.length === 1 ? votes[named[0]][0] : null,
    city, addresses: one ? { value: sites.size, ...one } : null,
  };
}

/* ── everything else ────────────────────────────────────────────────────── */

const CLOCK = /\b24\s?\/\s?7\b|\b24[- ]?h(?:ou)?rs?\b(?: a day)?|\baround the clock\b|\bday or night\b/i;
const FRONT_DESK = /\b(?:dispatcher|receptionist|call (?:cent(?:er|re)|handler|taker)s?(?: (?:agent|rep(?:resentative)?|manager|operator))?|customer (?:service|care|support) (?:rep(?:resentative)?|agent|advis[eo]r|coordinator|assistant|specialist)|front desk|office (?:administrator|assistant|coordinator|admin|manager)|service coordinator|scheduler)s?\b/i;
const HIRING = /\b(?:hiring|job openings?|open positions?|current (?:openings|vacancies|opportunities)|vacanc(?:y|ies)|join (?:our|the) team|apply (?:now|today|online|here|for)|now recruiting|we['’ ]?a?re (?:looking for|seeking|recruiting)|positions? available|careers?)\b/i;
const NOT_HIRING = /\b(?:not (?:currently |presently )?(?:hiring|recruiting)|no (?:current |open )?(?:openings|vacancies|positions)|no longer (?:hiring|accepting)|positions? (?:has been |is |have been |are )?filled)\b/i;
const COMPANY = /\b([A-Z0-9][\w&'’.-]{0,30}(?: (?:&|and|of|the|[A-Z0-9(][\w&'’.()-]{0,30})){0,6},? (?:Ltd|Limited|LTD|LIMITED|PLC|plc|LLP|llp))\b/g;
const COMPANY_NUMBER = /\b(?:compan(?:y|ies) (?:house )?(?:reg(?:istration|istered)?\.? ?)?(?:no|number|num)?\.?:?|registered (?:in|with) (?:england(?: (?:and|&) wales)?|wales|scotland|northern ireland|companies house)[^\n]{0,40}?|registration (?:no|number)\.?:?) {0,3}((?:SC|NI|OC|SO)?\d{6,8})\b/i;

function readCompany(pages: SitePage[], name: string): Fact<string> | null {
  const host = new URL(pages[0].url).hostname.replace(/^www\./, "").split(".")[0].replace(/[^a-z0-9]/g, "");
  const ours = new Set(words(name).filter((w) => !COMMON.has(w)));
  for (const p of pages) {
    const number = COMPANY_NUMBER.exec(p.text);
    if (!number) continue;
    // Near the number, and recognisably this business: footers name web designers and finance firms too.
    const from = Math.max(0, number.index - 250), near = p.text.slice(from, number.index + 200);
    for (const m of near.matchAll(COMPANY)) {
      // "Oak Heating is a trading name of Smith Group Ltd" ties the two together.
      const lead = near.slice(Math.max(0, m.index - 120), m.index), trading = /\b(?:trading name|trading style) of (?:the )?$/i.test(lead) && name.length > 3 && lead.toLowerCase().includes(name.toLowerCase());
      const mine = trading || words(m[1]).filter((w) => !COMMON.has(w)).some((w) => ours.has(w) || (w.length > 3 && host.includes(w)));
      if (mine) return { value: `${clean(m[1], 80)}, company no. ${number[1]}`, url: p.url, snippet: quote(p.text, number.index, number[0].length) };
    }
  }
  return null;
}

function readName(pages: SitePage[], biz: Business[]): Fact<string> | null {
  const home = pages[0], host = new URL(home.url).hostname.replace(/^www\./, "").split(".")[0].replace(/[^a-z0-9]/g, "");
  const typed = biz.map((b) => ({ n: str(b.d.name, 80), url: b.page.url })).find((b) => b.n);
  if (typed) return { value: typed.n, url: typed.url, snippet: `structured data: name ${typed.n}` };
  if (home.siteName && !/^(?:home|my site|website|wordpress)$/i.test(home.siteName)) return { value: home.siteName.slice(0, 80), url: home.url, snippet: `site name: ${home.siteName}` };
  // The part of the title that the domain repeats. "Best Plumber in Dayton" isn't a name.
  const part = home.title.split(/\s[|–—:•·-]\s|\s?[|•]\s?/).map((s) => s.trim()).find((s) => {
    const w = words(s).filter((x) => !COMMON.has(x));
    return s.length <= 60 && w.length > 0 && w.some((x) => x.length > 3 && host.includes(x)) && !/\b(?:in|near|best|top|#1)\b/i.test(s);
  });
  return part ? { value: part, url: home.url, snippet: `page title: ${home.title}` } : null;
}

function readHiring(pages: SitePage[]): Fact<string> | null {
  for (const p of pages) {
    for (const d of p.data) {
      const job = str(d.title, 100), until = Date.parse(str(d.validThrough, 40));
      if (typesOf(d).includes("JobPosting") && FRONT_DESK.test(job) && !(until < Date.now())) return { value: job, url: p.url, snippet: `structured data: job posting ${job}` };
    }
    if (NOT_HIRING.test(p.text)) continue;
    const jobsPage = p.kind === "careers";
    const g = new RegExp(FRONT_DESK.source, "gi");
    for (let m = g.exec(p.text), n = 0; m && n < 100; m = g.exec(p.text), n++) {
      const role = m[0], line = before(p.text, m.index, 120) + role + after(p.text, m.index + role.length, 120);
      // "Our receptionist will book you in" is staff. On a jobs page a short line is a listing.
      const listing = jobsPage && line.length < 70 && HIRING.test(p.text) && !/\b(?:our|call|speak|ask|contact|thank)\b/i.test(line);
      if (listing || (HIRING.test(line) && !/\b(?:our|call|contact) (?:friendly |office |helpful )?$/i.test(before(p.text, m.index, 30)))) {
        return { value: clean(role, 60), url: p.url, snippet: quote(p.text, m.index, role.length) };
      }
    }
  }
  return null;
}

const NUMBER: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const toNumber = (s: string) => NUMBER[s.toLowerCase()] ?? Number(s.replace(/,/g, ""));

/** `known` is a name the list already had. Pages must start with the home page. */
export function extract(pages: SitePage[], known?: string | null): Facts {
  const biz = businesses(pages);
  const name = readName(pages, biz);
  const label = known || name?.value || "";
  const place = readPlace(pages, biz);
  const country = place.country?.value ?? null;

  const clock = (m: RegExpExecArray, t: string) => {
    const b = before(t, m.index, 60), a = after(t, m.index + m[0].length, 60);
    if (NEGATED.test(b)) return false;
    // "within 24 hours", "24 hours' notice", "book online 24/7" and "24/7 monitoring" aren't a service at night.
    if (/\b(?:within|under|least|next|last|every|for|up to|in|after|first|than|least a)\s(?:just |about |the )?$/i.test(b) || /^['’\s-]{0,3}(?:notice|turnaround|response time|monitor|surveillance|online|in advance|or less|of (?:your|the|receiving))/i.test(a)) return false;
    if (/\bonline\b[^.!?]{0,30}$/i.test(b)) return false;
    return /emergenc|servic|availab|open|call|repair|phone|technician|engineer|answer|help|support|plumb|electric|heating|here for you|response|7 days/i.test(b + a);
  };
  const company = country === "GB" ? readCompany(pages, label) : null;

  const booking: Facts["booking"][] = [], chat: Facts["chat"][] = [], ai: Facts["ai"][] = [];
  let loader: string | null = null;
  for (const p of pages) {
    const w = findWidgets(p);
    loader ??= w.loader;
    for (const x of w.widgets) ({ booking, chat, ai })[x.kind].push({ value: x.name, url: p.url, snippet: `page source loads or links to ${clean(x.address, 120)}` });
  }
  const aiText = first(pages, /\b(?:our|an?|with|meet|powered by) (?:[\w'’-]{1,15} ){0,3}?(?:AI|A\.I\.|virtual AI|AI-powered)[- ](?:phone |voice |virtual |chat )?(?:receptionist|assistant|answering|agent|dispatcher)\b/, (m, t) => {
    const near = before(t, m.index, 80) + m[0] + after(t, m.index + m[0].length, 80);
    // A blog post asking whether trades should use one isn't using one.
    return plain(m, t) && /\b(?:our AI|meet|we use|chat(?:ting)? with|talk(?:ing)? to|speak(?:ing)? (?:to|with)|answered by|powered by|calls? (?:may|are|is|will))\b/i.test(near) && !/\?|\bshould\b|\bhow to\b|\bbenefits of\b/i.test(near);
  });

  const empty = pages[0].text.length < 200;
  const unread = pages.some((p) => p.truncated);
  const blindSpot = empty ? "the home page is drawn by scripts, which aren't run"
    : unread ? "a page was too long to read to the end"
    : pages.length < 2 ? "only the home page could be read"
    : loader ? `${loader} can add one after the page loads` : null;

  const solicit = first(pages, /\bno (?:[\w,/ ]{0,20} )?(?:solicit(?:ation|ations|ing|ors?)|unsolicited)\b|\b(?:do(?:es)? not|don['’]t|cannot|will not) (?:[\w]{1,12} ){0,3}(?:unsolicited|solicitations?|sales (?:calls|emails|pitches|enquiries|inquiries))\b|\bunsolicited (?:[\w-]{1,15} ){0,5}(?:(?:are|is) (?:not|prohibited|unwelcome)|(?:will be|are) (?:deleted|ignored|blocked|reported))/i,
    (m, t) => !/\b(?:resum|cv|candidate|recruit|agenc)/i.test(before(t, m.index, 60) + after(t, m.index, m[0].length + 60)) && !/\b(?:we|you)(?:['’]ll| will)? (?:never |not |receive |get |send )/i.test(before(t, m.index, 40) + m[0]));

  const team = first(pages, /\b(?:team of|over|more than|staff of|employs?|have) (\d{1,3}(?:,\d{3})?)\+? (?:[\w-]{1,15} ){0,3}(?:technicians?|engineers?|plumbers?|electricians?|roofers?|employees|team members|staff|professionals)\b/i,
    (m, t) => !/\byears?\b/i.test(m[0]) && !NEGATED.test(before(t, m.index, 20)));
  const places = first(pages, /\b(two|three|four|five|six|seven|eight|nine|ten|\d{1,3}) (?:convenient |local |office |branch |great )?(?:locations|offices|branches|showrooms)\b/i, (m) => toNumber(m[1]) > 1);
  const firstForm = pages.find((p) => p.form);

  return {
    name, ...readTrade(pages, biz), ...place, company,
    services: SERVICES.flatMap((s) => { const f = first(pages, new RegExp(`\\b${s.replace(/ /g, "[ -]")}`, "i")); return f ? [{ value: s, url: f.url, snippet: f.snippet }] : []; }).slice(0, 8),
    homeowners: fact(first(pages, /\bhome ?owners?\b|\bresidential\b|\byour home\b|\bdomestic (?:customers|properties|plumb|electric|heating|boiler|and commercial)/i, plain)),
    independent: fact(first(pages, /\b(?:family|locally|veteran|women|woman|independently)[- ](?:and [\w-]{1,20}[- ])?(?:owned|run)\b|\bowner[- ]operated\b/i,
      (m, t) => plain(m, t) && !/^ (?:restaurants|shops|stores|businesses|farms|companies)/i.test(after(t, m.index + m[0].length, 20)))),
    group: fact(first(pages, /\b(?:part|member|division|subsidiary) of (?:the )?[A-Z][\w&'’.-]{1,25}(?: [A-Z][\w&'’.-]{1,25}){0,4} (?:Group|Family of (?:Companies|Brands))\b|\ba Neighborly company\b/)
      ?? first(pages, /\b(?:each|every|all) (?:franchise|location|office)s? (?:is|are) (?:an? )?independently owned\b|\bfranchise opportunit(?:y|ies)\b|\bindependently owned (?:and operated )?franchise\b/i)),
    teamSize: team && { value: toNumber(team.match[1]), url: team.url, snippet: team.snippet },
    hours: readHours([...pages].sort((a, b) => Number(b.kind === "contact") - Number(a.kind === "contact")), biz),
    aroundTheClock: fact(first(pages, CLOCK, clock)),
    emergency: fact(first(pages, /\bemergency (?:[\w-]{1,15} ){0,2}(?:service|repair|plumb|call[- ]?out|electric|heating|roof|hvac|boiler|response)/i, plain)),
    afterHoursService: fact(first(pages, /\bafter[- ]hours? (?:service|emergenc(?:y|ies)|repairs?|support|calls|line|number)\b/i, plain)),
    emergencyInHoursOnly: fact(first(pages, /\bemergency (?:service|repairs?|calls?)[^.\n]{0,40}\b(?:during|within) (?:normal |regular |our )?(?:business|office|working|opening) hours\b/i, plain)),
    leaveMessage: fact(first(pages, /\bleave (?:us )?(?:an? |your )(?:[\w-]{1,12} ){0,2}(?:message|voice ?mail)\b/i, (m, t) => {
      const near = before(t, m.index, 120) + after(t, m.index, m[0].length + 80);
      // Above a contact form it means "write to us".
      return /after[- ]hours|outside (?:of )?(?:office|business|normal|opening|working)|voice ?mail|no[- ]?one|unable to (?:answer|take)|can['’]?t (?:answer|take)|miss(?:ed)? your call|don['’]?t answer|on (?:another|a) (?:call|job)|when we(?:['’]re| are) closed/i.test(near) && !/\b(?:form|below|fill)\b/i.test(near);
    })),
    callToBook: fact(first(pages, /\bcall (?:us |our office |now |today |[\d().+ -]{7,20} ){0,3}to (?:schedule|book|make|arrange|set up)\b|\b(?:bookings?|appointments?) (?:are |can )?(?:only )?(?:be )?(?:made |taken )?by (?:phone|telephone)(?: only)?\b/i, plain)),
    booking: booking[0] ?? null,
    bookingClaim: fact(first(pages, /\b(?:book|schedule)(?: (?:now|an? appointment|your appointment|service|your service|a visit|a repair|a job))? online\b|\bonline (?:booking|scheduling|scheduler|appointments?)\b/i, plain)),
    chat: chat[0] ?? null,
    chatClaim: fact(first(pages, /\b(?:live chat|chat with us|chat now|web ?chat)\b/i, plain)),
    ai: ai[0] ?? (aiText && { value: "named on the page", url: aiText.url, snippet: aiText.snippet }),
    contactForm: firstForm ? { value: true, url: firstForm.url, snippet: "a form with a message box" } : null,
    phone: readPhone(pages, biz, country),
    ...readEmail(pages, label),
    noSolicitation: fact(solicit),
    locations: places && { value: toNumber(places.match[1]), url: places.url, snippet: places.snippet },
    hiring: readHiring(pages),
    unincorporated: fact(first(pages, /\b(?:sole trader|(?:general |business |ordinary )partnership|partnership (?:of|between|t\/a|trading as))\b/i, plain)),
    blindSpot,
  };
}

export const tradeLabel = (f: Facts) => f.trades.map((t) => TRADES[t.value].label).join("/") || null;
