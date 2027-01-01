import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { parseCsv } from "@/server/marketing/sources";
import { Fetcher } from "@/server/marketing/research/fetch";
import { clean } from "@/server/marketing/research/html";
import { researchSite } from "@/server/marketing/research";
import { COLUMNS, ranked, toCsv, type Row } from "@/server/marketing/research/report";

/**
 * Read businesses' own websites and write a CSV for prospects:import.
 * Contacts nobody and doesn't touch the database.
 *
 *   npm run prospects:research -- https://a-business.example
 *   npm run prospects:research -- list.csv [--out data/prospects/new.csv] [--limit 20] [--refresh]
 *
 * The list needs a `website` column; business, trade, city and country are used
 * if present. A row that already has evidence, or that someone has acted on, is
 * left out of the new file, so importing it can't undo that work. --refresh
 * reads rows again that have evidence but are still only "researched".
 */
const AT_ONCE = 6;

async function main() {
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const out = resolve(option("--out") ?? `data/prospects/research-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`);
  const limit = Number(option("--limit") ?? 50);
  const refresh = args.includes("--refresh");
  const input = args.find((a) => !a.startsWith("--"));
  if (!input || !(limit > 0)) throw new Error("Give one website or a CSV file: npm run prospects:research -- https://a-business.example");
  const inside = relative(process.cwd(), out);
  // The repository is public and only data/ is ignored by git.
  if (!inside.startsWith("..") && !inside.startsWith("data/")) throw new Error("Write the result under data/, so a prospect list can't be committed.");
  const missedFile = out.replace(/(\.csv)?$/i, "-not-read.csv");
  for (const f of [out, missedFile]) if (existsSync(f)) throw new Error(`${f} already exists. Choose another --out.`);

  const all: Record<string, string>[] = /\.csv$/i.test(input) && existsSync(input) ? parseCsv(await readFile(input, "utf8")) : [{ website: input }];
  const value = (r: Record<string, string>, k: string) => (/^(?:unknown|none|n\/a)$/i.test(r[k]?.trim() ?? "") ? "" : (r[k] ?? "").trim());
  const kept = all.filter((r) => !/^(?:researched)?$/i.test(value(r, "status")) || (value(r, "evidence") && !refresh));
  const open = all.filter((r) => !kept.includes(r));
  const noSite = open.filter((r) => !value(r, "website")), todo = open.filter((r) => value(r, "website"));
  const batch = todo.slice(0, limit);

  const fetcher = new Fetcher();
  const rows: Row[] = [], missed = noSite.map((r) => ({ business: value(r, "business"), website: "", reason: "no website" }));
  const work = batch.values();
  // Different sites at once; the fetcher still asks each site for one page at a time.
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const r of work) {
      const known = { business: value(r, "business"), trade: value(r, "trade"), city: value(r, "city"), country: value(r, "country") };
      const got = await researchSite(value(r, "website"), fetcher, known).catch(() => ({ ok: false as const, website: value(r, "website"), reason: "its pages could not be understood" }));
      if (got.ok) {
        rows.push({ ...got.row, draft: r.draft ?? "", reply: r.reply ?? "" });
        console.log(`  read ${got.pages.length} pages  ${clean(got.row.business, 50)}  fit ${got.row.fit}  pain ${got.row.pain}`);
        for (const m of got.missed) console.log(`    not read: ${clean(m, 160)}`);
      } else {
        missed.push({ business: known.business, website: got.website, reason: got.reason });
        console.log(`  not read  ${clean(got.website, 80)}: ${got.reason}`);
      }
    }
  }));

  await mkdir(dirname(out), { recursive: true });
  const sorted = ranked(rows);
  if (sorted.length) await writeFile(out, toCsv(sorted, COLUMNS), { flag: "wx" });
  // Kept apart: importing a failed visit would wipe what is already known about that business.
  if (missed.length) await writeFile(missedFile, toCsv(missed, ["business", "website", "reason"]), { flag: "wx" });
  if (sorted.length === 1) console.log(`\n${sorted[0].brief}\n\nContact basis: ${clean(sorted[0].contact_basis, 300)}\nNext: ${clean(sorted[0].next_action, 300)}`);
  console.log(`\n${sorted.length} researched, ${missed.length} not read, ${kept.length} left as they were${todo.length > batch.length ? `, ${todo.length - batch.length} over the limit` : ""}. Nobody was contacted.`);
  if (sorted.length) console.log(`Review ${out}\nthen: npm run prospects:import -- "${out}"`);
  if (missed.length) console.log(`Not read: ${missedFile}`);
  process.exit(sorted.length || !batch.length ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
