import { readFileSync } from "node:fs";
import { and, eq, like } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { appointments, contacts, db, events, knowledgeChunks, knowledgeDocs, knowledgeFacts, locations, tenants, staff, type BusinessHours } from "@/server/db";
import { resolveFastPath } from "@/server/agent/fast-path";
import { ScriptedProvider } from "@/server/agent/providers/scripted";
import { screenOutbound } from "@/server/core/guardrails";
import { loadKnowledge } from "@/server/core/knowledge";
import { createBusiness } from "@/server/features/onboarding";
import { executeTool } from "@/server/agent/tools";
import { insideHours, saveHours } from "@/server/features/hours";
import { loadPrices, reviewPrices, savePrices, type PriceEdit } from "@/server/features/prices";
import { chatTurn } from "@/server/features/webchat";
import { hybridSearch } from "@/server/retrieval/retrieve";
import {
  addWebhook, disableIntake, removeStaff, removeWebhook, rotateIntakeKey, setAddress, setBookingsAtOnce, setNotOffered, setSourceSpend, setWays, setWebchatOrigins, updateBusiness, upsertStaff,
} from "@/server/settings";
import { POST as intake } from "@/app/api/leads/route";
import { testSlug } from "./test-tenant";

/**
 * Owner settings: every rule the /settings page relies on.
 *
 *   npm run settings:test
 */
process.env.LLM_PROVIDER = "scripted";
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.WEBHOOKS_ALLOW_PRIVATE;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** Changing prices after setup: what the owner confirms is all the agent has, everywhere it looks. */
async function prices(base: string) {
  const mine = like(tenants.slug, `${base}%`);
  await db.delete(tenants).where(mine);
  const make = async (country: "US" | "GB", services: { name: string; price: string }[]) => {
    const r = await createBusiness({
      name: base.replace(/-/g, " "), agentName: "Sam", trade: "plumbing", country, timezone: country === "GB" ? "Europe/London" : "America/Chicago",
      hours: [{ day: 1, open: "08:00", close: "17:00" }], serviceArea: "Austin", services,
      contact: { name: "Dana", email: "dana@example.com", phone: country === "GB" ? "07700 900123" : "(512) 555-0101" }, onCall: null, confirmed: true,
    });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return (await db.query.tenants.findFirst({ where: eq(tenants.slug, r.slug) }))!.id;
  };
  const settings = async (id: string) => (await db.query.tenants.findFirst({ where: eq(tenants.id, id) }))!.settings;
  const facts = (id: string) => db.query.knowledgeFacts.findMany({ where: eq(knowledgeFacts.tenantId, id) });
  const list = async (id: string) => Object.fromEntries((await loadPrices(id))!.services.map((s) => [s.name, s.price]));
  type Rows = PriceEdit["rows"];
  const edit = async (id: string, change: (rows: Rows) => Rows, patch: Partial<PriceEdit> = {}): Promise<PriceEdit> => {
    const now = (await loadPrices(id))!;
    return { version: now.version, rows: change(now.services.map((s) => ({ original: s.name, ...s }))), keep: [], confirmed: true, ...patch };
  };
  const price = (name: string, to: string) => (rows: Rows) => rows.map((r) => (r.name === name ? { ...r, price: to } : r));
  const added = (name: string, to: string) => (rows: Rows) => [...rows, { original: null, name, price: to }];
  const without = (name: string) => (rows: Rows) => rows.filter((r) => r.name !== name);

  const start = [{ name: "Diagnostic visit", price: "89" }, { name: "Water heater", price: "from $1,200" }, { name: "Repiping", price: "" }];
  try {
    const id = await make("US", start);
    const other = await make("US", start);
    const everything = async (t: string) => JSON.stringify([await facts(t), await db.query.knowledgeDocs.findMany({ where: eq(knowledgeDocs.tenantId, t) }), await settings(t)]);
    const otherBefore = await everything(other);

    console.log("\nPrices: saved only once confirmed");
    check("shows what setup saved, in order", JSON.stringify(await list(id)) === JSON.stringify({ "Diagnostic visit": "$89", "Water heater": "from $1,200", Repiping: "" }), JSON.stringify(await list(id)));
    const before = await everything(id);
    const review = await reviewPrices(id, await edit(id, price("Diagnostic visit", "119")));
    check("a check shows old and new", review.ok && review.changes.length === 1 && review.changes[0].was === "$89" && review.changes[0].now === "$119", JSON.stringify(review));
    const un = await savePrices(id, await edit(id, price("Diagnostic visit", "119"), { confirmed: false }));
    check("without the tick nothing is saved", !un.ok && Boolean(un.errors.confirmed) && (await everything(id)) === before);
    check("nor by checking", (await everything(id)) === before);

    console.log("\nPrices: the agent uses a change at once");
    const ask = async (text: string, reply: string) => {
      ScriptedProvider.reset();
      ScriptedProvider.enqueue(reply);
      const r = await chatTurn({ tenantId: id, sessionId: "settings-test-prices-session", text });
      return { ...r, system: ScriptedProvider.requests[0]?.system ?? "" };
    };
    const old = await ask("How much is a diagnostic visit?", "The diagnostic visit is $89.");
    check("before: told $89, and may say it", old.system.includes("Diagnostic visit: $89") && old.reply?.body.includes("$89") === true);
    check("a change saves", (await savePrices(id, await edit(id, price("Diagnostic visit", "119")))).ok);
    const fresh = await ask("And how much is it now?", "The diagnostic visit is $119.");
    check("the next message in the same chat is told $119, not $89", fresh.system.includes("Diagnostic visit: $119") && !fresh.system.includes("$89") && fresh.reply?.body.includes("$119") === true);
    const stale = await ask("So how much?", "The diagnostic visit is $89.");
    check("the old price, below the new range, is held if the model repeats it", stale.reply === null && stale.waitingForTeam);
    const spoken = await resolveFastPath(id, "Is there a charge for a visit?");
    check("the instant answer on a call has it too", spoken.kind === "full" && spoken.text.includes("$119") , JSON.stringify(spoken));
    const waiting = await reviewPrices(id, await edit(id, price("Diagnostic visit", "129")));
    check("no warning for a draft about another amount", waiting.ok && waiting.drafts === 0);
    const back = await savePrices(id, await edit(id, price("Diagnostic visit", "89")));
    const again = await reviewPrices(id, await edit(id, price("Diagnostic visit", "119")));
    check("a draft waiting in the inbox with the old price is pointed out", back.ok && again.ok && again.drafts === 1, again.ok ? `${again.drafts}` : "");

    console.log("\nPrices: add, rename, clear, remove");
    check("adds", (await savePrices(id, await edit(id, added("Drain cleaning", "$1500 - 2500")))).ok);
    check("and writes $1500 so the reply check reads it right", (await list(id))["Drain cleaning"] === "$1,500 - 2,500" && screenOutbound("It's $1,500.", await settings(id)).allow);
    check("its name counts as an enquiry on a call", (await settings(id)).domainTerms?.includes("drain cleaning") === true);
    check("renames, keeping its place", (await savePrices(id, await edit(id, (rows) => rows.map((r) => (r.name === "Water heater" ? { ...r, name: "Water heater install" } : r))))).ok &&
      Object.keys(await list(id)).join() === "Diagnostic visit,Water heater install,Repiping,Drain cleaning", Object.keys(await list(id)).join());
    check("two services can swap names", (await savePrices(id, await edit(id, (rows) => rows.map((r) =>
      r.name === "Diagnostic visit" ? { ...r, name: "Drain cleaning" } : r.name === "Drain cleaning" ? { ...r, name: "Diagnostic visit" } : r)))).ok &&
      (await list(id))["Drain cleaning"] === "$89" && (await list(id))["Diagnostic visit"] === "$1,500 - 2,500");
    check("a cleared price leaves the service, unpriced", (await savePrices(id, await edit(id, price("Drain cleaning", "")))).ok && (await list(id))["Drain cleaning"] === "" &&
      !(await facts(id)).some((f) => f.category === "pricing" && f.key === "Drain cleaning"));
    check("removes", (await savePrices(id, await edit(id, without("Diagnostic visit")))).ok);
    const known = (await loadKnowledge(id)).factsBlock;
    check("a removed service is nowhere in what the agent knows", !known.includes("Diagnostic visit") && !known.includes("2,500"), known);
    check("nor a reason to call", !Object.values((await settings(id)).outboundReasons ?? {}).includes("Diagnostic visit"));
    check("and its price is held", !screenOutbound("It's $2,500.", await settings(id)).allow && screenOutbound("From $1,200.", await settings(id)).allow);
    check("with the last price gone every figure is held", (await savePrices(id, await edit(id, price("Water heater install", "")))).ok && !screenOutbound("It's $1,200.", await settings(id)).allow);
    check("removing everything leaves an empty list", (await savePrices(id, await edit(id, () => []))).ok && (await loadPrices(id))!.services.length === 0 &&
      !(await facts(id)).some((f) => f.category === "services" || f.category === "pricing"));
    check("and prices can be added again", (await savePrices(id, await edit(id, added("Diagnostic visit", "89")))).ok && (await settings(id)).priceFloor === 89);

    console.log("\nPrices: what isn't accepted");
    const safe = await everything(id);
    const refused = async (label: string, change: (rows: Rows) => Rows, field: string) => {
      const r = await savePrices(id, await edit(id, change));
      check(label, !r.ok && Boolean(r.errors[field]), r.ok ? "saved" : JSON.stringify(r.errors));
    };
    await refused("a negative price", price("Diagnostic visit", "-50"), "services.0.price");
    await refused("a negative price with a symbol", price("Diagnostic visit", "-$50"), "services.0.price");
    await refused("a huge price", price("Diagnostic visit", "$99999999"), "services.0.price");
    await refused("zero instead of free", price("Diagnostic visit", "0"), "services.0.price");
    await refused("a misplaced comma", price("Diagnostic visit", "$1,50"), "services.0.price");
    await refused("a range the wrong way round", price("Diagnostic visit", "$500 - $200"), "services.0.price");
    await refused("no amount", price("Diagnostic visit", "cheap"), "services.0.price");
    await refused("another country's currency", price("Diagnostic visit", "£80"), "services.0.price");
    await refused("a price that is too long", price("Diagnostic visit", `$89 ${"x".repeat(200)}`), "services.0.price");
    await refused("a name already listed, whatever its case", added("DIAGNOSTIC  visit", "99"), "services.1.name");
    await refused("no name", added("", "99"), "services.1.name");
    await refused("a hidden NUL character", price("Diagnostic visit", "$89\u0000"), "services.0.name");
    await refused("an unpriced name that would split in two", added("Taps, sinks", ""), "services.1.name");
    await refused("no change", (rows) => rows, "form");
    await refused("a row that was never there", () => [{ original: "Nope", name: "Nope", price: "1" }], "form");
    await refused("one row sent twice", (rows) => [rows[0], { ...rows[0], name: "Copy" }], "form");
    check("the wrong shape", !(await savePrices(id, null)).ok && !(await savePrices(id, { rows: 5 })).ok);
    check("none of those changed anything", (await everything(id)) === safe);

    console.log("\nPrices: two people at once");
    const [x, y] = [await edit(id, price("Diagnostic visit", "99")), await edit(id, price("Diagnostic visit", "109"))];
    const both = await Promise.all([savePrices(id, x), savePrices(id, y)]);
    const lost = both.find((r) => !r.ok);
    check("one is saved, the other told to reload", both.filter((r) => r.ok).length === 1 && lost?.ok === false && lost.conflict === true, JSON.stringify(both));
    const now = (await list(id))["Diagnostic visit"], top = (await settings(id)).priceCeiling;
    check("the price and the range agree", now === `$${top}`, `${now}, ${top}`);

    console.log("\nPrices: the old price in other text");
    check("sets up", (await savePrices(id, await edit(id, price("Diagnostic visit", "$89, waived with a repair")))).ok);
    const [doc] = await db.insert(knowledgeDocs).values({ tenantId: id, title: "Common questions",
      content: "We are family run. Do you charge to come out? Yes, $89 diagnostic.\n\nParking costs 89 dollars a year. We work Saturdays." }).returning();
    await db.insert(knowledgeChunks).values({ tenantId: id, docId: doc.id, content: doc.content });
    await db.insert(knowledgeFacts).values([
      { tenantId: id, category: "policy", key: "Call-out", value: "The call-out is $89.00. We text before arriving." },
      { tenantId: id, category: "policy", key: "Deposit", value: "$890 on large jobs" },
    ]);
    const up = await edit(id, price("Diagnostic visit", "$119"));
    const found = await reviewPrices(id, up);
    if (!found.ok) throw new Error(JSON.stringify(found.errors));
    check("each passage is shown, and $890 isn't one", found.mentions.length === 3, JSON.stringify(found.mentions));
    const parking = found.mentions.find((m) => m.text.includes("Parking"))!;
    check("saves with one kept", (await savePrices(id, { ...up, keep: [parking.id] })).ok);
    const text = (await db.query.knowledgeDocs.findFirst({ where: eq(knowledgeDocs.id, doc.id) }))!.content;
    check("the question and its answer are gone, the rest stays", text === "We are family run. Parking costs 89 dollars a year. We work Saturdays.", text);
    const pack = await loadKnowledge(id);
    check("the agent has no $89 left", !(pack.factsBlock + pack.proseBlock).includes("$89.") && !(pack.factsBlock + pack.proseBlock).includes("$89 ") && pack.factsBlock.includes("Call-out: We text before arriving.") && pack.factsBlock.includes("$890"));
    const chunks = await db.query.knowledgeChunks.findMany({ where: eq(knowledgeChunks.docId, doc.id) });
    check("nor does what it searches, which still works", chunks.length === 1 && chunks[0].content === text && (await hybridSearch(id, "Saturdays")).length === 1);
    const log = await db.query.events.findMany({ where: and(eq(events.tenantId, id), eq(events.type, "prices_changed")), orderBy: (e, { desc }) => desc(e.createdAt) });
    const last = log[0]?.payload as { changes: { was: string; now: string }[]; removedText: string[] };
    check("the audit trail has old, new and what was taken out", last.changes[0].was === "$89, waived with a repair" && last.changes[0].now === "$119" && last.removedText.length === 2, JSON.stringify(last));
    await db.insert(knowledgeFacts).values({ tenantId: id, category: "policy", key: "Later", value: "added in another tab" });
    const moved = await savePrices(id, { ...up, version: up.version });
    check("a save based on text that has changed since is refused", !moved.ok && moved.conflict === true);

    console.log("\nHow long each service takes");
    const gone = await make("US", [{ name: "Cut", price: "40" }, { name: "Colour", price: "90" }, { name: "Patch test", price: "" }]);
    /** Postgres keeps keys in its own order. */
    const sorted = (o: object) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    const lengths = async () => sorted((await settings(gone)).serviceMinutes ?? {});
    const mins = (name: string, to: string) => (rows: Rows) => rows.map((r) => (r.name === name ? { ...r, minutes: to } : r));
    const rename = (from: string, to: string) => (rows: Rows) => rows.map((r) => (r.name === from ? { ...r, name: to } : r));
    const keeps = async (label: string, change: (rows: Rows) => Rows, want: object) => {
      const r = await savePrices(gone, await edit(gone, change));
      check(label, r.ok && (await lengths()) === sorted(want), r.ok ? await lengths() : JSON.stringify(r.errors));
    };
    await db.update(tenants).set({ settings: { ...(await settings(gone)), serviceMinutes: { "By hand": 45 }, priceFloor: 5, priceCeiling: 500 } }).where(eq(tenants.id, gone));
    const shown = await reviewPrices(gone, await edit(gone, mins("Colour", "120 minutes")));
    check("a check shows old and new", shown.ok && JSON.stringify(shown.changes[0].length) === '{"was":"","now":"120"}' && shown.rows[1].minutes === "120", JSON.stringify(shown));
    await keeps("set on its own, and one set by hand stays", mins("Colour", "120"), { "By hand": 45, Colour: 120 });
    check("the price and a range set by hand don't move", (await list(gone)).Colour === "$90" && (await settings(gone)).priceCeiling === 500);
    await keeps("an unpriced service can have one", mins("Patch test", "15"), { "By hand": 45, Colour: 120, "Patch test": 15 });
    await keeps("a price change keeps it", price("Colour", "95"), { "By hand": 45, Colour: 120, "Patch test": 15 });
    await keeps("a rename takes it along, and leaves nothing under the old name", rename("Colour", "Full colour"), { "By hand": 45, "Full colour": 120, "Patch test": 15 });
    await keeps("a swap of names swaps them", (rows) => rows.map((r) => (r.name === "Cut" ? { ...r, name: "Full colour" } : r.name === "Full colour" ? { ...r, name: "Cut" } : r)), { "By hand": 45, Cut: 120, "Patch test": 15 });
    await keeps("removing a service drops it", without("Cut"), { "By hand": 45, "Patch test": 15 });
    await keeps("the name used again starts with none", added("Cut", "40"), { "By hand": 45, "Patch test": 15 });
    await keeps("blank clears it", mins("Patch test", " "), { "By hand": 45 });
    for (const [label, to] of [["too short", "5"], ["too long", "500"], ["words", "an hour"]]) {
      const r = await savePrices(gone, await edit(gone, mins("Cut", to)));
      check(`${label} is refused beside its own field`, !r.ok && Object.keys(r.errors).join() === `services.${Object.keys(await list(gone)).indexOf("Cut")}.minutes`, JSON.stringify(r));
    }
    const two = await Promise.all([savePrices(gone, await edit(gone, mins("Cut", "30"))), setBookingsAtOnce(gone, "4"), updateBusiness(gone, { agentName: "Robin" })]);
    const after = await settings(gone);
    check("saved at the same moment as two other settings, all three are kept", two.every((r) => r.ok) && after.serviceMinutes?.Cut === 30 && after.bookingsAtOnce === 4 && after.agentName === "Robin", JSON.stringify(after));
    const older = await edit(gone, mins("Cut", "60"));
    await savePrices(gone, await edit(gone, mins("Cut", "45")));
    const late = await savePrices(gone, older);
    check("a save over someone else's new length is refused", !late.ok && late.conflict === true);

    console.log("\nWhat the business doesn't do");
    const not = async () => (await facts(gone)).find((f) => f.category === "services" && f.key === "Not offered")?.value;
    const open = await edit(gone, price("Cut", "45"));
    check("saves, tidied", (await setNotOffered(gone, " nails,, waxing \n Nails ")).ok && (await not()) === "nails, waxing", await not());
    check("without upsetting a price change that is half done", (await savePrices(gone, open)).ok);
    check("replaces", (await setNotOffered(gone, "nails")).ok && (await not()) === "nails");
    const clash = await setNotOffered(gone, "cut, nails");
    check("a service it does is refused, and nothing changes", !clash.ok && clash.error.includes('"cut"') && (await not()) === "nails");
    const taken = await savePrices(gone, await edit(gone, added("Nails", "20")));
    check("nor can one of these be added as a service", !taken.ok && Object.keys(taken.errors).some((k) => k.endsWith(".name")));
    check("blank removes the fact", (await setNotOffered(gone, " , ")).ok && (await not()) === undefined);

    console.log("\nHow many at once, and where");
    check("blank is unset", (await setBookingsAtOnce(gone, "")).ok && !("bookingsAtOnce" in (await settings(gone))));
    check("0, 201 and words are refused", !(await setBookingsAtOnce(gone, "0")).ok && !(await setBookingsAtOnce(gone, "201")).ok && !(await setBookingsAtOnce(gone, "lots")).ok);
    const here = (await db.query.locations.findFirst({ where: eq(locations.tenantId, gone) }))!.id;
    const area = (text: string) => ({ [here]: text });
    const areas = async () => (await db.query.locations.findFirst({ where: eq(locations.id, here) }))!.serviceArea.join();
    check("nothing ticked is refused", !(await setWays(gone, [], area("Austin"))).ok && !(await setWays(gone, ["elsewhere"], area("Austin"))).ok);
    const bare = await setWays(gone, ["travel"], area(" "));
    check("going to customers needs an area", !bare.ok && bare.field === `serviceArea.${here}` && (await areas()) === "Austin");
    check("they come to us: no area needed, and the old one is kept but not told", (await setWays(gone, ["visit"], {})).ok && (await areas()) === "Austin" && !(await loadKnowledge(gone)).factsBlock.includes("Austin"));
    check("and a booking is an appointment", (await settings(gone)).bookingNoun === "appointment");
    check("going out again, with a new area", (await setWays(gone, ["travel", "visit"], area("Austin, Leander"))).ok && (await areas()) === "Austin,Leander" && (await loadKnowledge(gone)).ways?.join() === "travel,visit");

    {
      console.log("\nThe address");
      const addr = (street: string, city = "Austin", postcode = "") => ({ street, city, region: "TX", postcode });
      const row = async (id = here) => (await db.query.locations.findFirst({ where: eq(locations.id, id) }))!;
      const asked = async (q: string) => { const f = await resolveFastPath(gone, q); return f.kind === "full" ? f.text : null; };
      check("customers come in: a town is needed, a street isn't", !(await setAddress(gone, here, addr("", ""))).ok && (await setAddress(gone, here, addr(""))).ok);
      check("with no street it says the town, and that the team will confirm the rest", /^We're based in Austin, Texas\. I don't have a street address here/.test((await asked("What's your address?")) ?? ""), String(await asked("What's your address?")));
      const code = await setAddress(gone, here, addr("", "Austin", "78701"));
      check("a postcode without its street is refused", !code.ok && Boolean(code.errors.postcode));
      check("saves, tidied", (await setAddress(gone, here, addr(" 12  Example St ", "Austin", "78701"))).ok && (await row()).addressLine1 === "12 Example St" && (await row()).postalCode === "78701");
      check("and is what the assistant gives", (await asked("What's your address?")) === "We're at 12 Example Street, Austin, Texas." && (await loadKnowledge(gone)).factsBlock.includes("12 Example St, Austin, TX, 78701"));
      const leaving = await setWays(gone, ["online"], {});
      check("going online only, the saved street isn't given out without asking", !leaving.ok && leaving.field === "share" && leaving.error.includes("12 Example St") && (await loadKnowledge(gone)).ways?.includes("visit") === true);
      check("taking it off lets the change through", (await setAddress(gone, here, addr(""))).ok && (await setWays(gone, ["online"], {})).ok);
      const house = await setAddress(gone, here, addr("1 Home Lane"));
      check("nor can one be added by accident after that", !house.ok && Boolean(house.errors.share) && (await row()).addressLine1 === null);
      check("unless the owner says it can be given out", (await setAddress(gone, here, addr("1 Office Park"), true)).ok && (await row()).addressLine1 === "1 Office Park");
      check("once agreed, other answers aren't held up by it", (await setWays(gone, ["travel"], area("Austin"))).ok);
      const theirs = (await db.query.locations.findFirst({ where: eq(locations.tenantId, other) }))!.id;
      check("another business's location can't be changed", !(await setAddress(gone, theirs, addr(""), true)).ok);

      console.log("\nOpening hours");
      const day = (n: number, open: string, close: string) => ({ day: n, open, close });
      const was = async (id = here) => (await row(id)).hours;
      const hours = async (next: BusinessHours[], id = here) => saveHours(gone, id, next, await was(id));
      const bad = async (label: string, next: BusinessHours[], field: string) => { const r = await hours(next); check(label, !r.ok && Boolean(r.errors[field]), JSON.stringify(r)); };
      const kept = JSON.stringify(await was());
      await bad("no days", [], "hours");
      await bad("overlapping", [day(1, "09:00", "13:00"), day(1, "12:00", "17:00")], "hours.1");
      await bad("under an hour", [day(1, "09:00", "09:30")], "hours.1");
      check("none of those changed anything", JSON.stringify(await was()) === kept);
      const wide = [day(2, "13:00", "17:00"), day(2, "09:00", "12:00"), day(5, "18:00", "02:00")];
      const saved = await hours(wide);
      check("a break and a late close save, in order", saved.ok && saved.outside === null && JSON.stringify((await was()).map((h) => `${h.day} ${h.open}`)) === '["2 09:00","2 13:00","5 18:00"]', JSON.stringify(saved));
      check("the agent is told them", (await loadKnowledge(gone)).factsBlock.includes("Tue 09:00-12:00 and 13:00-17:00, Fri 18:00-02:00 (next day)"));
      const TZ = "America/Chicago";
      const next = (weekday: number, time: string, after = 0) => {
        for (let d = 2 + after; ; d++) {
          const date = formatInTimeZone(new Date(Date.now() + d * 86_400_000), TZ, "yyyy-MM-dd");
          if (new Date(`${date}T12:00:00Z`).getUTCDay() === weekday) return fromZonedTime(`${date}T${time}:00`, TZ);
        }
      };
      const [who] = await db.insert(contacts).values({ tenantId: gone, displayName: "Sam", primaryPhone: "+15125550190" }).returning();
      const booking = (startsAt: Date, more: Partial<typeof appointments.$inferInsert> = {}) => ({
        tenantId: gone, contactId: who.id, locationId: here, service: "Cut", startsAt, endsAt: new Date(startsAt.getTime() + 3600_000), status: "confirmed" as const, ...more });
      const before = await db.insert(appointments).values([
        booking(next(2, "09:00")), booking(next(2, "16:00")), booking(next(2, "16:00"), { status: "cancelled" }), booking(next(6, "00:30")),
        booking(next(2, "15:30"), { locationId: null }), booking(new Date(Date.now() - 7 * 86_400_000)),
      ]).returning();
      const same = await hours(wide);
      check("bookings inside the hours aren't counted, one after midnight included", same.ok && same.outside === null, JSON.stringify(same));
      const short = await hours([day(2, "09:00", "12:00"), day(5, "18:00", "01:00")]);
      check("a shorter week counts the live, upcoming ones left outside", short.ok && short.outside?.count === 3 && /at \d/.test(short.outside.first), JSON.stringify(short));
      const now = await db.query.appointments.findMany({ where: eq(appointments.tenantId, gone) });
      check("and leaves every booking as it was", now.length === before.length && before.every((b) => now.some((n) => n.id === b.id && n.status === b.status && n.startsAt.getTime() === b.startsAt.getTime())));
      const ctx = async () => ({ tenant: (await db.query.tenants.findFirst({ where: eq(tenants.id, gone) }))!, location: await row(), contactId: "", conversationId: "" });
      const offered = ((await executeTool(await ctx(), "check_availability", { service: "x", days: 14 })).slots ?? []) as { starts_at: string }[];
      check("only the new hours are offered", offered.length > 0 && offered.every((s) => formatInTimeZone(s.starts_at, TZ, "i HH:mm") < "2 12:00" || formatInTimeZone(s.starts_at, TZ, "i") >= "5"), JSON.stringify(offered));
      check("two openings that touch hold a booking across them", insideHours(next(1, "11:30"), new Date(next(1, "11:30").getTime() + 3600_000), [day(1, "09:00", "12:00"), day(1, "12:00", "17:00")], TZ) &&
        !insideHours(next(1, "11:30"), new Date(next(1, "11:30").getTime() + 3600_000), [day(1, "09:00", "12:00"), day(1, "12:30", "17:00")], TZ));
      check("24:00 is midnight", insideHours(next(1, "23:00"), new Date(next(1, "23:00").getTime() + 3600_000), [day(1, "18:00", "24:00")], TZ));

      await savePrices(gone, await edit(gone, mins("Cut", "240")));
      const tight = await hours([day(2, "09:00", "12:00")]);
      check("a day too short for a service is refused, and names it", !tight.ok && tight.errors.hours.includes("Cut (240 minutes)") && (await was()).length === 2, JSON.stringify(tight));
      check("one that fits it exactly isn't", (await hours([day(2, "09:00", "13:00")])).ok);
      const old = await was();
      const race = await Promise.all([saveHours(gone, here, [day(2, "09:00", "14:00")], old), saveHours(gone, here, [day(3, "09:00", "14:00")], old)]);
      check("two saves from the same page: one is kept, the other told", race.filter((r) => r.ok).length === 1 && race.some((r) => !r.ok && /changed somewhere else/.test(r.errors.hours)), JSON.stringify(race));
      const both = await Promise.all([hours([day(2, "09:00", "13:00")]), savePrices(gone, await edit(gone, mins("Cut", "300")))]);
      const longest = Math.max(...(await was()).map((h) => Number(h.close.slice(0, 2)) - Number(h.open.slice(0, 2)))) * 60;
      check("a shorter day and a longer service at once can't both pass", both.filter((r) => r.ok).length === 1 && (await settings(gone)).serviceMinutes!.Cut <= longest, JSON.stringify(both));
      check("another business's hours can't be changed", !(await saveHours(gone, theirs, [day(1, "09:00", "17:00")], await was(theirs))).ok && !(await saveHours(gone, "nope", [day(1, "09:00", "17:00")], [])).ok);

      const [second] = await db.insert(locations).values({ tenantId: gone, name: "Second shop", timezone: TZ, hours: [day(3, "09:00", "17:00")], serviceArea: ["Waco"], addressLine1: "2 Example Rd", city: "Waco" }).returning();
      const firstBefore = JSON.stringify(await row());
      check("with two locations, hours and address change only the one named", (await hours([day(4, "10:00", "18:00")], second.id)).ok && (await setAddress(gone, second.id, addr("3 Example Rd", "Waco"), true)).ok &&
        JSON.stringify(await row()) === firstBefore && (await row(second.id)).addressLine1 === "3 Example Rd" && (await was(second.id))[0].day === 4);
      check("and so do areas", (await setWays(gone, ["travel"], { [second.id]: "Waco, Temple" })).ok && (await row(second.id)).serviceArea.join() === "Waco,Temple" && (await areas()) === "Austin", JSON.stringify(await row()));
      const loose = await hours([day(4, "10:00", "11:00")], second.id);
      check("a booking with no location isn't put down to either", loose.ok && loose.outside === null);
    }

    console.log("\nPrices: one business can't touch another");
    const foreign = await savePrices(id, { ...(await edit(other, price("Diagnostic visit", "1"))) });
    check("another business's edit is refused", !foreign.ok);
    check("and nothing of theirs changed through any of this", (await everything(other)) === otherBefore);

    console.log("\nPrices: businesses set up by hand, and in the UK");
    await db.update(tenants).set({ settings: { ...(await settings(other)), priceFloor: 10, priceCeiling: 15000 } }).where(eq(tenants.id, other));
    await db.update(knowledgeFacts).set({ value: "typically $6k, by size" }).where(and(eq(knowledgeFacts.tenantId, other), eq(knowledgeFacts.key, "Water heater")));
    check("adding unpriced work leaves a range set by hand", (await savePrices(other, await edit(other, added("Gutters", "")))).ok && (await settings(other)).priceCeiling === 15000);
    await db.delete(knowledgeFacts).where(and(eq(knowledgeFacts.tenantId, other), eq(knowledgeFacts.category, "services")));
    const order = Object.keys(await list(other)).join();
    await savePrices(other, await edit(other, price("Water heater", "$5,000")));
    check("with no services list, an edited price keeps its place", Object.keys(await list(other)).join() === order && order === "Diagnostic visit,Water heater", order);
    await db.update(knowledgeFacts).set({ value: "typically $6k, by size" }).where(and(eq(knowledgeFacts.tenantId, other), eq(knowledgeFacts.key, "Water heater")));
    check("an old price the rules would now refuse doesn't block other edits", (await savePrices(other, await edit(other, added("Taps", "75")))).ok && (await list(other))["Water heater"] === "typically $6k, by size");
    const uk = await make("GB", [{ name: "Boiler service", price: "95" }]);
    check("pounds in the UK", (await loadPrices(uk))!.symbol === "£" && (await savePrices(uk, await edit(uk, price("Boiler service", "110")))).ok && (await list(uk))["Boiler service"] === "£110");
    const dollars = await savePrices(uk, await edit(uk, price("Boiler service", "$110")));
    check("and dollars are refused there", !dollars.ok && Boolean(dollars.errors["services.0.price"]));

    console.log("\nSettings actions");
    const source = readFileSync("src/app/settings/actions.ts", "utf8");
    check("every one checks the owner itself", source.match(/export async function/g)?.length === source.match(/= await tenantOrThrow\(\)/g)?.length &&
      /async function tenantOrThrow\(\) \{\s+return \(await requireBusiness\("owner"\)\)\.tenant;/.test(source));
  } finally {
    await db.delete(tenants).where(mine);
  }
}

async function main() {
  const slug = await testSlug("settings-test");
  await db.delete(tenants).where(eq(tenants.slug, slug));
  const [tenant] = await db.insert(tenants).values({
    name: "Settings Test", slug, country: "US", timezone: "America/New_York",
    settings: { businessName: "Settings Test", agentName: "Alex", priceFloor: 89 },
  }).returning();
  const settings = async () => (await db.query.tenants.findFirst({ where: eq(tenants.id, tenant.id) }))!.settings ?? {};

  try {
    console.log("\nBusiness");
    check("saves a new name", (await updateBusiness(tenant.id, { businessName: "Settings Test HVAC", agentName: "Sam" })).ok);
    const s1 = await settings();
    check("and keeps every other setting", s1.businessName === "Settings Test HVAC" && s1.agentName === "Sam" && s1.priceFloor === 89);
    check("rejects a one-letter name", !(await updateBusiness(tenant.id, { businessName: "X" })).ok);
    await updateBusiness(tenant.id, { asrContext: "" });
    check("blank speech hints are removed, not stored empty", (await settings()).asrContext === undefined);

    console.log("\nSaved at the same moment");
    // Each pair used to read the same old settings, and the later write dropped the earlier one.
    let lost = 0;
    for (let i = 0; i < 10; i++) {
      await Promise.all([
        updateBusiness(tenant.id, { agentName: `Agent ${i}` }),
        setSourceSpend(tenant.id, { google_lsa: String(i + 1) }),
      ]);
      const s = await settings();
      if (s.agentName !== `Agent ${i}` || s.sourceSpend?.google_lsa !== i + 1) lost++;
    }
    check("two different settings are both kept", lost === 0, lost ? `${lost} of 10 lost one` : "");
    const hooks = ["https://example.com/a", "https://example.com/b"];
    const added = await Promise.all(hooks.map((url) => addWebhook(tenant.id, url, [])));
    const urls = async () => ((await settings()).webhooks ?? []).map((w) => w.url).sort().join();
    check("two CRM endpoints are both kept", added.every((r) => r.ok) && (await urls()) === hooks.join(), await urls());
    const twice = await Promise.all([1, 2].map(() => addWebhook(tenant.id, "https://example.com/c", [])));
    check("the same endpoint added twice is saved once", twice.filter((r) => r.ok).length === 1);
    await Promise.all([...hooks, "https://example.com/c"].map((url) => removeWebhook(tenant.id, url)));
    check("endpoints removed together are all gone", (await urls()) === "", await urls());
    await updateBusiness(tenant.id, { agentName: "Sam" });
    await setSourceSpend(tenant.id, {});

    console.log("\nTeam");
    check("adds a person, normalising the phone", (await upsertStaff(tenant.id, { name: "Dana", email: "Dana@Example.com", phone: "(617) 555-0101", onCall: true })).ok);
    const dana = await db.query.staff.findFirst({ where: eq(staff.tenantId, tenant.id) });
    check("stored as E.164 with a lower-case email", dana?.phone === "+16175550101" && dana.email === "dana@example.com" && dana.onCall === true);
    const dup = await upsertStaff(tenant.id, { name: "Dana 2", email: "dana@example.com" });
    check("the same email twice is refused with a sentence", !dup.ok && !dup.ok && dup.error.includes("already on the team"), dup.ok ? "" : dup.error);
    const badPhone = await upsertStaff(tenant.id, { name: "Sam", email: "sam@example.com", phone: "call me" });
    check("an unreadable phone is refused", !badPhone.ok);
    check("updates in place", (await upsertStaff(tenant.id, { id: dana!.id, name: "Dana W", email: "dana@example.com", onCall: false })).ok &&
      (await db.query.staff.findFirst({ where: eq(staff.id, dana!.id) }))?.onCall === false);
    await removeStaff(tenant.id, dana!.id);
    check("removes", (await db.query.staff.findMany({ where: eq(staff.tenantId, tenant.id) })).length === 0);

    console.log("\nLead intake key");
    const k1 = await rotateIntakeKey(tenant.id);
    const k2 = await rotateIntakeKey(tenant.id);
    const call = (key: string) => intake(new Request(`http://localhost/api/leads?tenant=${slug}`, {
      method: "POST", headers: { "content-type": "application/json", "x-intake-key": key },
      body: JSON.stringify({ source: "website", phone: "6175550123", message: "need a quote" }),
    }));
    check("keys are long and unguessable", (k2.value ?? "").length >= 30 && k1.value !== k2.value);
    check("the new key works", (await call(k2.value!)).status === 202);
    check("the replaced key stops working at once", (await call(k1.value!)).status === 401);
    await disableIntake(tenant.id);
    check("turning intake off refuses even the current key", (await call(k2.value!)).status === 401 && (await settings()).intakeKey === undefined);

    console.log("\nWebsite chat origins");
    const o = await setWebchatOrigins(tenant.id, "https://www.example.com/contact, https://example.com\nhttps://example.com/");
    check("normalised to origins, de-duplicated", o.ok && o.value?.join() === "https://www.example.com,https://example.com", o.ok ? o.value?.join() : o.error);
    check("http refused for a real site", !(await setWebchatOrigins(tenant.id, "http://example.com")).ok);
    check("http allowed for a local dev server", (await setWebchatOrigins(tenant.id, "http://localhost:3000")).ok);
    check("nonsense refused with a sentence", !(await setWebchatOrigins(tenant.id, "my website")).ok);

    console.log("\nLead source spend");
    const sp = await setSourceSpend(tenant.id, { angi: "$1,200", thumbtack: "", google_lsa: "350.5" });
    check("amounts parsed, blanks dropped", sp.ok && JSON.stringify(sp.value) === '{"angi":1200,"google_lsa":350.5}', JSON.stringify(sp.value));
    check("a negative amount is refused", !(await setSourceSpend(tenant.id, { angi: "-5" })).ok);
    check("words are refused", !(await setSourceSpend(tenant.id, { angi: "lots" })).ok);
    const { sourceRoi } = await import("@/server/queries/source-roi");
    const roi = sourceRoi([{ source: "angi", leads: 12, booked: 3 }, { source: "voice", leads: 5, booked: 2 }], { angi: 1200, thumbtack: 300 }, 30);
    const angi = roi.find((r) => r.source === "angi")!;
    check("cost per lead and per booked job", angi.costPerLead === 100 && angi.costPerBooked === 400);
    check("a source without spend shows no cost", roi.find((r) => r.source === "voice")?.spend === null);
    check("a paid source with no leads still shows, so the waste is visible", roi.some((r) => r.source === "thumbtack" && r.leads === 0 && r.spend === 300));
    check("spend is prorated to the window (7 days of $1,200/month)", sourceRoi([{ source: "angi", leads: 1, booked: 1 }], { angi: 1200 }, 7)[0].spend === 280);

    console.log("\nWebhooks");
    const w = await addWebhook(tenant.id, "https://hooks.zapier.com/hooks/catch/123/abc", ["lead.created", "appointment.booked"]);
    check("a public https endpoint is added with a fresh secret", w.ok && (w.value ?? "").startsWith("whsec_"), w.ok ? "" : w.error);
    check("the same URL twice is refused", !(await addWebhook(tenant.id, "https://hooks.zapier.com/hooks/catch/123/abc", [])).ok);
    const internal = await addWebhook(tenant.id, "https://169.254.169.254/latest/meta-data", []);
    check("cloud metadata address refused at save time", !internal.ok, internal.ok ? "" : internal.error);
    check("http refused", !(await addWebhook(tenant.id, "http://example.com/hook", [])).ok);
    check("an unknown event name refused", !(await addWebhook(tenant.id, "https://example.com/hook", ["lead.deleted"])).ok);
    await removeWebhook(tenant.id, "https://hooks.zapier.com/hooks/catch/123/abc");
    check("removes", ((await settings()).webhooks ?? []).length === 0);
  } finally {
    await db.delete(tenants).where(eq(tenants.id, tenant.id));
  }
  await prices(await testSlug("settings-prices-test"));

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
