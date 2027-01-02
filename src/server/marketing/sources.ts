import { readFile } from "node:fs/promises";
import { freshSignal, type FreshSignal } from "./signals";

/**
 * Where prospects come from. Each source returns what it found; the store
 * decides what may be kept. No source contacts a business, reads a social
 * network, or guesses an email address.
 */
export type ProspectRow = {
  name: string; trade: string | null; city: string | null; country: string;
  website: string | null; phone: string | null; publicEmail: string | null;
  fit: number | null; pain: number | null;
  evidence: string; evidenceUrls: string[];
  lawfulBasis: string | null; nextAction: string | null;
  status: string; researchedAt: Date;
  fresh: FreshSignal[];
  /** "Why now" entries that couldn't be used, as written. */
  badFresh: string[];
};

export type Found =
  | { kind: "researched"; row: ProspectRow }
  /** Shown to the person who searched, then dropped: only the ID may be stored. */
  | { kind: "place"; placeId: string; name: string; website: string | null; attributions: string[] };

export interface ProspectSource {
  name: string;
  ready(): boolean;
  find(input: string): Promise<Found[]>;
}

/* ── the find-customers skill's CSV ─────────────────────────────────────── */

/** RFC 4180: quoted fields may hold commas, newlines and doubled quotes. */
export function csvRows(text: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let row: string[] = [], field = "", quoted = false, line = 1, start = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") line++;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field.replace(/\r$/, "")); rows.push({ line: start, cells: row }); row = []; field = ""; start = line; }
    else field += c;
  }
  if (quoted) throw new Error("The CSV ends inside a quoted field, so it may be cut off. Nothing was imported.");
  if (field || row.length) { row.push(field.replace(/\r$/, "")); rows.push({ line: start, cells: row }); }
  return rows.filter((r, i) => !i || r.cells.some(Boolean));
}

export function parseCsv(text: string): Record<string, string>[] {
  const [head, ...body] = csvRows(text).map((r) => r.cells);
  return body.map((r) => Object.fromEntries((head ?? []).map((h, i) => [h.replace(/^\uFEFF/, "").trim(), r[i] ?? ""])));
}

/** Only http(s). Anything else in an imported file, such as javascript:, is not a link. */
export function httpUrl(raw: string | null | undefined): string | null {
  try {
    const u = new URL(String(raw ?? "").trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/** The skill writes "unknown" when a page didn't say, and "none yet" for no lawful basis. */
const known = (s: string | undefined): string | null => {
  const t = (s ?? "").trim().slice(0, 2000);
  return !t || /^(?:unknown|none|none yet|n\/a)$/i.test(t) ? null : t;
};
const score = (s: string | undefined): number | null => (/^[0-5]$/.test((s ?? "").trim()) ? Number(s) : null);

/** Optional `why_now` column: one "kind YYYY-MM-DD url note" per line, or separated by " ; ". */
function readFresh(text: string): Pick<ProspectRow, "fresh" | "badFresh"> {
  const fresh: FreshSignal[] = [], badFresh: string[] = [];
  for (const line of text.split(/\n|\s;\s/).map((l) => l.trim()).filter(Boolean)) {
    const [kind, date, url, ...note] = line.split(/\s+/);
    const s = freshSignal(kind, date ?? "", httpUrl(url), note.join(" "));
    if (s) fresh.push(s);
    else badFresh.push(line.slice(0, 120));
  }
  return { fresh, badFresh };
}

export function csvRow(r: Record<string, string>): ProspectRow {
  const date = new Date(r.date);
  return {
    name: known(r.business) ?? "", trade: known(r.trade), city: known(r.city),
    country: (known(r.country) ?? "unknown").toUpperCase().replace(/^UK$/, "GB"),
    website: httpUrl(r.website), phone: known(r.public_phone), publicEmail: known(r.public_email),
    fit: score(r.fit), pain: score(r.pain), evidence: known(r.evidence) ?? "",
    evidenceUrls: (r.evidence_urls ?? "").split(/[\s|]+/).map(httpUrl).filter((u) => u !== null),
    lawfulBasis: known(r.contact_basis), nextAction: known(r.next_action),
    status: (r.status ?? "").trim().toLowerCase(),
    researchedAt: Number.isNaN(date.getTime()) ? new Date() : date,
    ...readFresh(r.why_now ?? ""),
  };
}

export const csvSource: ProspectSource = {
  name: "csv",
  ready: () => true,
  async find(path) {
    return parseCsv(await readFile(path, "utf8")).map((r) => ({ kind: "researched" as const, row: csvRow(r) }));
  },
};

/* ── Google Places (New), Text Search ───────────────────────────────────── */

/**
 * Off until GOOGLE_PLACES_API_KEY is set. Google's terms let us keep the place
 * ID and nothing else, and forbid using Maps content to train a model. So a hit
 * is a pointer to a business to research on its own website, never a signal.
 * https://developers.google.com/maps/documentation/places/web-service/policies
 *
 * websiteUri puts the request on the Enterprise price tier.
 * shortcut: first 20 results only, add nextPageToken when a search needs more.
 */
export const placesSource: ProspectSource = {
  name: "google_places",
  ready: () => Boolean(process.env.GOOGLE_PLACES_API_KEY),
  async find(query) {
    const key = process.env.GOOGLE_PLACES_API_KEY;
    if (!key) throw new Error("GOOGLE_PLACES_API_KEY is not set, so Google Places is off.");
    const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "places.id,places.displayName,places.websiteUri,places.attributions",
      },
      // Many trades have no shopfront; without the flag Google leaves them out.
      body: JSON.stringify({ textQuery: query, pageSize: 20, includePureServiceAreaBusinesses: true }),
      signal: AbortSignal.timeout(10_000),
    });
    // Status only: an error body can echo the request, and with it the key.
    if (!res.ok) throw new Error(`Google Places refused the search (HTTP ${res.status}).`);
    const data = (await res.json()) as {
      places?: { id: string; displayName?: { text?: string }; websiteUri?: string; attributions?: { provider?: string }[] }[];
    };
    return (data.places ?? []).map((p) => ({
      kind: "place" as const, placeId: p.id, name: p.displayName?.text ?? "", website: httpUrl(p.websiteUri),
      attributions: (p.attributions ?? []).flatMap((a) => a.provider ?? []),
    }));
  },
};
