import { httpUrl } from "../sources";
import { domainOf } from "../store";
import { extract, type Facts, type SitePage } from "./extract";
import { bareHost, MAX_CRAWL_DELAY_MS, type Fetcher } from "./fetch";
import { parsePage } from "./html";
import { pickPages, toRow, type Known, type Row } from "./report";

/**
 * Reads a few pages of one business's own website and reports what they say.
 * It contacts nobody and stores nothing: the caller gets a CSV row to review.
 */
export type Researched =
  | { ok: true; row: Row; facts: Facts; pages: { url: string; kind: string }[]; missed: string[] }
  | { ok: false; website: string; reason: string };

/** The home page and five more. */
const MAX_PAGES = 6;
/** After this, finish with what has been read. */
const SITE_BUDGET_MS = 45_000;

export async function researchSite(raw: string, fetcher: Fetcher, known: Known = {}, now = new Date()): Promise<Researched> {
  const typed = raw.trim(), website = httpUrl(/^[a-z][a-z0-9+.-]*:/i.test(typed) && !/^[\w.-]+:\d+/.test(typed) ? typed : `https://${typed}`);
  const fail = (reason: string): Researched => ({ ok: false, website: website ?? typed.slice(0, 200), reason });
  if (!website) return fail("the address is not valid");
  if (!domainOf(website)) return fail("it is a page on a shared site, not the business's own website");

  const own = bareHost(new URL(website).hostname);
  const within = (u: URL) => bareHost(u.hostname) === own || u.hostname.endsWith(`.${own}`);
  const started = Date.now();
  const home = await fetcher.page(website, within);
  if (!home.ok) return fail(home.reason);

  const pages: SitePage[] = [{ ...parsePage(home.html, home.url, home.truncated), kind: "home" }];
  const missed: string[] = [];
  let unsure = false;
  const slow = await fetcher.crawlDelay(home.url) > MAX_CRAWL_DELAY_MS;
  if (slow) { unsure = true; missed.push("other pages: robots.txt asks for long gaps between visits"); }
  for (const next of slow ? [] : pickPages(pages[0].links, home.url, within, MAX_PAGES - 1)) {
    if (Date.now() - started > SITE_BUDGET_MS) { missed.push(`${next.url}: out of time`); unsure = true; break; }
    const got = await fetcher.page(next.url, within);
    if (got.ok) {
      if (!pages.some((p) => p.url === got.url)) pages.push({ ...parsePage(got.html, got.url, got.truncated), kind: next.kind });
    } else {
      missed.push(`${next.url}: ${got.reason}`);
      // A dead link hides nothing. Anything else may hide the booking tool or a "no solicitation" notice.
      if (!/^HTTP (?:404|410)$/.test(got.reason)) unsure = true;
      if (got.stop) break;
    }
  }
  const facts = extract(pages, known.business);
  if (unsure && !facts.blindSpot) facts.blindSpot = "some pages could not be read";
  return { ok: true, row: toRow(facts, website, pages.length, known, now), facts, pages: pages.map(({ url, kind }) => ({ url, kind })), missed };
}
