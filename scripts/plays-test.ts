import { PLAYS, playsFor } from "@/server/marketing/plays";
import { readTrades } from "@/server/marketing/signals";

/**
 * Which outreach plays a prospect is offered, and what their drafts may say.
 * Pure: no database, no model, nothing sent.
 *
 *   npm run plays:test
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}
const SIGNALS = ["hiring_front_desk", "reviews_no_callback", "running_ads", "new_location", "new_licence", "closed_evenings", "no_online_booking"];
const NOT_HOME = ["Dog grooming", "Hair salon", "Car repair", "Letting agent", "Photographer"];
const ids = (trade: string, country: string, signals: string[]) => playsFor({ trade, country, signals }).map((p) => p.id);
const emailed = PLAYS.filter((p) => p.channel === "email" || p.channel === "partner");

console.log("\nCountry and trade");
check("6 to 10 plays, each with its own id", PLAYS.length >= 6 && PLAYS.length <= 10 && new Set(PLAYS.map((p) => p.id)).size === PLAYS.length);
check("every country a play fits has its rule written down", PLAYS.every((p) => p.fits.countries.every((c) => p.lawful[c])));
check("only known signals are used", PLAYS.every((p) => (p.fits.signals ?? []).every((s) => SIGNALS.includes(s))));
check("every signal leads to a play", SIGNALS.every((s) => PLAYS.some((p) => p.fits.signals?.includes(s))));
check("Google's calls are a US play", ids("HVAC", "US", ["closed_evenings"]).includes("google_call_check"));
for (const c of ["CA", "GB"]) check(`… and not offered in ${c}`, !ids("HVAC", c, ["closed_evenings"]).includes("google_call_check"));
for (const t of ["Dog grooming", "Nail salon", "Car repair"]) check(`… and offered to ${t} in the US only`, ids(t, "US", ["closed_evenings"]).includes("google_call_check") && !ids(t, "GB", ["closed_evenings"]).includes("google_call_check"));
for (const t of ["Letting agent", "Photographer", "Roofing"]) check(`… and not to ${t}, which no source names`, !ids(t, "US", SIGNALS).includes("google_call_check"));
check("Google's calls: look for Google's offer before writing", PLAYS.find((p) => p.id === "google_call_check")!.steps.some((x) => /have AI check prices/.test(x)));
check("a roofer isn't offered a play for other trades", !ids("Roofing", "US", ["new_licence"]).includes("new_licence"));
check("'Plumbing/HVAC' counts as both trades", ids("Plumbing/HVAC", "US", ["new_licence"])[0] === "new_licence");
for (const t of NOT_HOME) check(`${t}: met where they work, not at a trade counter or about licences`, ids(t, "US", SIGNALS).includes("quiet_visit") && !["trade_counter", "new_licence"].some((id) => ids(t, "US", SIGNALS).includes(id)));
check("home trades keep the trade counter", ids("HVAC", "US", []).includes("trade_counter") && !ids("HVAC", "US", []).includes("quiet_visit"));
check("a car garage isn't a garage door firm", readTrades("Garage").join() === "car_repair" && readTrades("Garage doors").join() === "garage" && readTrades("Garage door repair").join() === "garage" && readTrades("Wedding photographer").length === 0);
check("only home trades are spoken to as trades", PLAYS.filter((p) => !p.fits.trades || p.fits.trades.includes("other")).every((p) => !/\btrades?\b|on a job|what the job is/i.test(p.draft({ business: "Acme" }))));
check("a signal we don't have isn't assumed", !ids("HVAC", "US", []).includes("hiring_front_desk"));
for (const c of ["FR", "unknown", ""]) check(`country '${c}' gets no play`, ids("HVAC", c, SIGNALS).length === 0);

console.log("\nMost specific first");
const order = ids("HVAC", "US", ["hiring_front_desk", "new_licence"]);
check("signal and trade, then signal, then general",
  order[0] === "new_licence" && order[1] === "hiring_front_desk" && order[2] === "trade_counter", order.join(", "));
check("no signals leaves the general plays", playsFor({ trade: "HVAC", country: "GB", signals: [] }).every((p) => !p.fits.signals));
check("sorting leaves PLAYS as it was", PLAYS[0].id === "hiring_front_desk");

console.log("\nDrafts");
const BAD_REVIEW = "They never called me back, awful";
for (const p of PLAYS) {
  for (const kind of [undefined, ...(p.fits.signals ?? [])]) {
    const text = p.draft({ business: "Northside Family Heating, Cooling and Plumbing", city: "Spokane", signal: kind ? { kind, text: BAD_REVIEW } : undefined });
    const words = text.split(/\s+/).filter(Boolean).length;
    const label = `${p.id}${kind ? ` (${kind})` : ""}`;
    check(`${label}: under 120 words`, words < 120, `${words}`);
    check(`${label}: says it's new, one ask at the end, evidence not repeated`,
      /\bnew\b/i.test(text) && text.split("\n\n").filter((s) => !s.startsWith("[YOUR NAME], Leadgen")).at(-1)!.endsWith("?") && !text.includes(BAD_REVIEW));
  }
}
for (const p of emailed) {
  const text = p.draft({ business: "Acme" });
  check(`${p.id}: subject, postal address, sales label and opt-out`,
    text.startsWith("Subject: ") && text.includes("[POSTAL ADDRESS]") && /sales email/.test(text) && /Reply "no" and I won't write again/.test(text));
}

console.log("\nLimits");
const BANNED = /robocall|auto-?dial|\bsms\b|text message|whatsapp|\bdms?\b|direct message|scrap(?:e|ing)|\bfake|pretend|mystery shop|bulk|automated (?:message|email)/i;
const CLAIMS = /guarantee|\d\s?%|[$£€]\s?\d|24\/7|limited time|act now|last chance|spots? left|our (?:customers|clients)|trusted by|case stud|\breviews?\b/i;
for (const p of PLAYS) {
  const draft = p.draft({ business: "Acme", city: "Leeds", signal: { kind: p.fits.signals?.[0] ?? "", text: "" } });
  const hit = [p.name, ...p.steps, draft].join("\n").match(BANNED) ?? draft.match(CLAIMS);
  check(`${p.id}: no banned tactic or claim`, !hit, hit?.[0]);
}
const calls = PLAYS.filter((p) => p.channel === "human_call");
check("a person makes every call", calls.every((p) => p.steps.some((s) => /\byou call\b/i.test(s)) && Object.values(p.lawful).every((l) => /never an AI voice/.test(l))));
check("UK email rule excludes sole traders", emailed.every((p) => !p.lawful.GB || /Never a sole trader/.test(p.lawful.GB)));
check("Canadian email rule needs consent on record", emailed.every((p) => !p.lawful.CA || /implied consent on record/.test(p.lawful.CA)));

console.log("\nA hostile business name");
const nasty = "<b>Acme</b> $& ${x} <script>";
const named = PLAYS.filter((p) => p.draft({ business: "Acme" }).includes("Acme"));
check("markup stays as typed", named.length > 0 && named.every((p) => p.draft({ business: nasty }).includes(nasty)));
check("a newline can't add a line to an email",
  emailed.every((p) => !/^Bcc:/m.test(p.draft({ business: "Acme\r\nBcc: someone@example.com" }))));

console.log(failures ? `\n✗ ${failures} failed` : "\n✓ all passed");
process.exit(failures ? 1 : 0);
