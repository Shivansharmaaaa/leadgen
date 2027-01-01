import { inArray } from "drizzle-orm";
import { db, prospects } from "@/server/db";
import { csvSource, placesSource } from "@/server/marketing/sources";
import { domainOf, saveFound } from "@/server/marketing/store";

/**
 * Bring prospects into /prospects. Contacts nobody. Safe to run again.
 *
 *   npx tsx --env-file=.env scripts/prospects-import.ts [file.csv]
 *   npx tsx --env-file=.env scripts/prospects-import.ts --places "plumbers in Dayton OH"
 *
 * --places needs GOOGLE_PLACES_API_KEY and is billed by Google. It lists
 * businesses to research and keeps only their place IDs, as Google's terms require.
 */
async function main() {
  const [first, query] = process.argv.slice(2);
  const places = first === "--places";
  if (places && !query) throw new Error('Say what to search for: --places "plumbers in Dayton OH"');
  const source = places ? placesSource : csvSource;
  const found = await source.find(places ? query : first ?? "data/prospects/prospects.csv");
  const saved = await saveFound(found, source.name);

  if (!places) {
    console.log(`${saved.added} added, ${saved.updated} updated, ${saved.skipped.length} skipped`);
    for (const s of saved.skipped) console.log(`  skipped ${s}`);
    process.exit(0);
  }
  const hits = found.filter((f) => f.kind === "place");
  const domains = hits.map((h) => domainOf(h.website)).filter((d) => d !== null);
  const have = new Set((await db.select({ d: prospects.domain }).from(prospects).where(inArray(prospects.domain, domains))).map((r) => r.d));
  console.log(`Google Maps: ${hits.length} found, ${saved.places} new place IDs kept. Research each on its own website next.\n`);
  for (const h of hits) {
    const by = h.attributions.length ? `  (${h.attributions.join(", ")})` : "";
    console.log(`  ${h.name}  ${h.website ?? "no website"}${have.has(domainOf(h.website)) ? "  already in the tracker" : ""}${by}`);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
