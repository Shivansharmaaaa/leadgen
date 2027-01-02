/**
 * What we know about a prospect, as yes / no / not known.
 *
 * Signals are read from the researcher's evidence text by fixed phrases. A
 * phrase that isn't there leaves the signal out, because "the page didn't say"
 * is not evidence of absence. Evidence that says both is left out too.
 */
export const SIGNALS = {
  independent: { yes: "Independent or family-owned", no: "Part of a larger group" },
  online_booking: { yes: "Already has online booking", no: "No online booking found" },
  live_chat: { yes: "Already has website chat", no: "No website chat found" },
  after_hours: { yes: "Offers after-hours service", no: "No after-hours answering" },
  ai_receptionist: { yes: "Already has an AI receptionist", no: "No AI receptionist" },
} as const;

export type SignalKey = keyof typeof SIGNALS;
/** A key that is absent is unknown. */
export type Signals = Partial<Record<SignalKey, boolean>>;
export const SIGNAL_KEYS = Object.keys(SIGNALS) as SignalKey[];

const PHRASES: Record<SignalKey, { yes: RegExp; no: RegExp; unknown?: RegExp }> = {
  independent: {
    yes: /\b(?:family|locally|veteran|women|independently)[- ](?:and [\w-]+[- ])?owned\b|\blocally and family-owned\b/i,
    no: /\bmember of [^.;]* group\b|\bFive Star\b|\bWrench Group\b/i,
  },
  online_booking: {
    yes: /\bonline scheduler in (?:page )?source\b|\bSchedule Engine\b|\bonline booking(?:;|$)|(?<!online )\bscheduler (?:in source|embedded)\b/i,
    no: /\bno live chat or instant online booking\b|\bno (?:instant )?online (?:scheduler|booking)\b/i,
    unknown: /\bbooking(?: and chat)? not (?:confirmed|checked)\b/i,
  },
  live_chat: {
    yes: /\bPodium\b|\bChiirp\b|\bhas (?:live|website) chat\b/i,
    no: /\bno live chat\b|\bno online scheduler or chat\b|\bno chat seen\b/i,
    unknown: /\bchat(?: and after-hours)? not (?:confirmed|checked)\b/i,
  },
  after_hours: {
    yes: /\b24\/7\b|\b24-hour\b|(?<!unknown )\bafter-hours service\b/i,
    no: /\bafter hours,? leave a message\b|\bleave a message if\b|\bafter hours is pre-scheduled only\b|\bemergency service is during business hours\b/i,
    unknown: /\bafter-hours(?: answering)? (?:unknown|not (?:checked|confirmed))\b/i,
  },
  ai_receptionist: { yes: /\b(?:has|uses|already has) an? AI (?:receptionist|answering)\b/i, no: /(?!)/ },
};

export function readSignals(evidence: string): Signals {
  const out: Signals = {};
  for (const key of SIGNAL_KEYS) {
    const p = PHRASES[key];
    if (p.unknown?.test(evidence)) continue;
    const yes = p.yes.test(evidence), no = p.no.test(evidence);
    if (yes !== no) out[key] = yes;
  }
  return out;
}

/** `home` marks home repairs and improvements: trade counters, licences and Google's repair calls are only for those. */
export const TRADES = {
  hvac: { label: "HVAC", home: true, match: /hvac|heating|cooling|air con/i },
  plumbing: { label: "Plumbing", home: true, match: /plumb/i },
  electrical: { label: "Electrical", home: true, match: /electric/i },
  roofing: { label: "Roofing", home: true, match: /roof/i },
  garage: { label: "Garage doors", home: true, match: /garage doors?/i },
  car_repair: { label: "Car repair", home: false, match: /(?:car|auto|vehicle) (?:repair|servic)|\bgarages?\b(?! doors?)|(?:car|auto|vehicle) mechanic|body ?shop|\bmot\b|tyres?|tires?/i },
  lettings: { label: "Lettings and property", home: false, match: /letting|estate agen|real estate|realtor|property manage/i },
  pets: { label: "Pet care", home: false, match: /groom|kennel|cattery|(?:dog|pet|cat)[- ](?:walk|sit|board|care|train)|pet care/i },
  salon: { label: "Hair and beauty", home: false, match: /salon|hair|barber|beauty/i },
  removals: { label: "Removals", home: false, match: /^removals?|(?:house|home|office) remov|\bmovers?\b|moving compan/i },
  cleaning: { label: "Cleaning and gardens", home: false, match: /^clean|(?:house|home|domestic|office|window|carpet) clean|garden(?:er|ing)|landscap|lawn/i },
} as const;
export type TradeKey = keyof typeof TRADES;
export const TRADE_KEYS = Object.keys(TRADES) as TradeKey[];

/** "Plumbing/HVAC" is both. Empty = a field we have no name for, which counts neither for nor against it. */
export const readTrades = (trade: string | null): TradeKey[] => TRADE_KEYS.filter((k) => TRADES[k].match.test(trade ?? ""));

/* ── "why now" signals ──────────────────────────────────────────────────── */

/**
 * Things that happened lately and won't stay true. A person or the CSV enters
 * them, each with its page and date. `days` is how long one counts: a judgement
 * of how fast each goes stale, not a measurement.
 */
export const SIGNAL_KINDS = {
  hiring_front_desk: { label: "Hiring for the front desk", days: 45 },
  reviews_no_callback: { label: "Recent reviews mention no callback", days: 90 },
  running_ads: { label: "Running ads", days: 30 },
  new_location: { label: "Opened a new location", days: 120 },
  new_licence: { label: "New licence", days: 120 },
  closed_evenings: { label: "Closed evenings or weekends", days: 180 },
  no_online_booking: { label: "No online booking", days: 90 },
} as const;
export type SignalKind = keyof typeof SIGNAL_KINDS;
export const SIGNAL_KIND_KEYS = Object.keys(SIGNAL_KINDS) as SignalKind[];

export type FreshSignal = { kind: SignalKind; seenAt: Date; expiresAt: Date; url: string; note: string | null };

/** 1 on the day, halving three times over its life, 0 once expired or before it was seen. */
export function strength(s: Pick<FreshSignal, "seenAt" | "expiresAt">, at: Date): number {
  const age = at.getTime() - s.seenAt.getTime(), life = s.expiresAt.getTime() - s.seenAt.getTime();
  return age < 0 || age >= life ? 0 : 0.5 ** ((3 * age) / life);
}

/** Null unless it has a known kind, a real past date and a page that shows it. */
export function freshSignal(kind: string, date: string, url: string | null, note: string, now = new Date()): FreshSignal | null {
  const seenAt = new Date(`${date}T00:00:00Z`);
  if (!Object.hasOwn(SIGNAL_KINDS, kind) || !url || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  // toISOString catches 30 February, which Date rolls into March.
  if (Number.isNaN(seenAt.getTime()) || seenAt.toISOString().slice(0, 10) !== date || seenAt > now) return null;
  const k = kind as SignalKind;
  return { kind: k, seenAt, expiresAt: new Date(seenAt.getTime() + SIGNAL_KINDS[k].days * 86400_000), url, note: note.trim().slice(0, 300) || null };
}
