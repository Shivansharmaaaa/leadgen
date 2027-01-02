import { eq } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { appointments, calendarConnections, contacts, conversations, db, locations, tenants, type BusinessHours, type TenantSettings } from "@/server/db";
import { busiest, executeTool, type AgentContext } from "@/server/agent/tools";
import { partOfDay } from "@/server/agent/scheduling";
import { testSlug } from "./test-tenant";

/** Booking for any field: how long each service takes, how many at once, the part of the day asked for, and odd hours. */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail && !ok ? `  — ${detail}` : ""}`);
}

const TZ = "America/Toronto";
/** A date well ahead, so "an hour's notice" never matters. */
const DATE = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10), NEXT = new Date(Date.now() + 11 * 86_400_000).toISOString().slice(0, 10);
const every = (open: string, close: string): BusinessHours[] => [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open, close }));
const at = (time: string, date = DATE) => fromZonedTime(`${date}T${time}:00`, TZ).toISOString();

async function main() {
  const slug = await testSlug("booking-test");
  const made: string[] = [];
  const business = async (hours: BusinessHours[], settings: TenantSettings = {}) => {
    const [tenant] = await db.insert(tenants).values({ name: "Booking", slug: `${slug}-${made.length}`, country: "CA", timezone: TZ, settings }).returning();
    made.push(tenant.id);
    const [location] = await db.insert(locations).values({ tenantId: tenant.id, name: "Main", timezone: TZ, hours }).returning();
    let n = 0;
    return async (heard = ""): Promise<AgentContext> => {
      const [contact] = await db.insert(contacts).values({ tenantId: tenant.id, displayName: "Sam Lee", primaryPhone: `+1416555${String(1000 + n++)}` }).returning();
      const [thread] = await db.insert(conversations).values({ tenantId: tenant.id, contactId: contact.id, channel: "webchat" }).returning();
      return { tenant, location, contactId: contact.id, conversationId: thread.id, heard };
    };
  };
  const open = async (ctx: AgentContext, input: Record<string, unknown> = {}) => {
    const r = await executeTool(ctx, "check_availability", { service: "service visit", from_date: DATE, days: 1, ...input }) as { slots?: { starts_at: string }[] };
    return (r.slots ?? []).map((s) => formatInTimeZone(new Date(s.starts_at), TZ, "HH:mm"));
  };
  const book = async (ctx: AgentContext, starts: string, service = "visit", more = {}) => (await executeTool(ctx, "book_appointment", { service, starts_at: starts, ...more })).ok;

  try {
    console.log("\nHow long it takes");
    const salon = await business(every("09:00", "17:00"), { bookingsAtOnce: 2, serviceMinutes: { Balayage: 180, "Men's cut": 30 } });
    const colour = await salon("I'd love a balayage, when are you free?");
    check("the customer's words set the length", (await open(colour, { part_of_day: "afternoon" })).at(-1) === "14:00", String(await open(colour, { part_of_day: "afternoon" })));
    check("booked for its own length, whatever the model says", await book(colour, at("09:00"), "Balayage", { duration_minutes: 30 }));
    const [row] = await db.select().from(appointments).where(eq(appointments.contactId, colour.contactId));
    check("three hours in the calendar", row.endsAt.getTime() - row.startsAt.getTime() === 180 * 60_000);
    check("too long to finish before closing is refused", !(await book(await salon(), at("15:00"), "Balayage")));
    const other = await salon();
    await book(other, at("16:00", NEXT), "Head massage");
    const [hour] = await db.select().from(appointments).where(eq(appointments.contactId, other.contactId));
    check("a service with no length given is an hour", hour?.endsAt.getTime() - hour?.startsAt.getTime() === 60 * 60_000);

    console.log("\nMore than one at a time");
    check("a second stylist's 9:00 is still offered", (await open(await salon())).includes("09:00"));
    check("… and can be booked", await book(await salon(), at("09:00"), "Men's cut"));
    check("a third at the same time is refused", !(await book(await salon(), at("09:00"), "Men's cut")));
    check("… and not offered", !(await open(await salon("men's cut please"))).includes("09:00"));
    check("once the short one ends there is room again", await book(await salon(), at("09:30"), "Men's cut"));
    const one = await business(every("09:00", "17:00"));
    check("one at a time unless told otherwise", await book(await one(), at("10:00")) && !(await book(await one(), at("10:30"))));
    const mine = await one();
    check("booking the same time twice for one person is one booking", await book(mine, at("13:00")) && await book(mine, at("13:00")) && (await db.select().from(appointments).where(eq(appointments.contactId, mine.contactId))).length === 1);
    const pair = await business(every("09:00", "17:00"), { bookingsAtOnce: 2 });
    const callers = [await pair(), await pair(), await pair(), await pair(), await pair(), await pair()];
    const rush = await Promise.all(callers.map((c) => book(c, at("11:00"))));
    check("six callers want two places at the same moment: two get them", rush.filter(Boolean).length === 2, String(rush));
    await db.insert(calendarConnections).values({ tenantId: callers[0].tenant.id, refreshToken: "test", busy: [[Date.parse(at("14:00")), Date.parse(at("15:00"))]] });
    const offered = await open(await pair(), { part_of_day: "afternoon" });
    check("the owner being busy closes both places", !offered.includes("14:00") && offered.includes("15:00") && !(await book(await pair(), at("14:00"))), String(offered));
    const d = (h: number) => new Date(Date.UTC(2030, 0, 1, h));
    check("two that only follow each other count as one", busiest([{ start: d(9), end: d(10) }, { start: d(10), end: d(11) }], d(9), d(11)) === 1);

    console.log("\nThe part of the day they asked for");
    check("an afternoon starts at noon", (await open(await one(), { part_of_day: "afternoon" }))[0] === "12:00");
    check("nothing in the evening: the day's open times instead", (await open(await one(), { part_of_day: "evening" })).length > 0);
    for (const [said, part] of [["Tuesday afternoon after school?", "afternoon"], ["Anything in the morning?", "morning"], ["Good morning, can I come in the evening?", "evening"], ["morning or afternoon, I don't mind", null], ["I can't do mornings", null], ["Good afternoon", null], ["Friday at 3", null]] as const)
      check(`'${said}' → ${part}`, partOfDay(said) === part, String(partOfDay(said)));

    console.log("\nHours that aren't nine to five");
    const lunch = await business([...every("09:00", "12:00"), ...every("13:00", "17:00")]);
    check("no booking across a lunch break", !(await open(await lunch())).includes("11:30") && !(await book(await lunch(), at("12:00"))) && await book(await lunch(), at("13:00")));
    const late = await business(every("18:00", "01:00"));
    check("open past midnight", (await open(await late(), { part_of_day: "evening" })).includes("21:00"), String(await open(await late())));
    check("half past eleven can be booked, and midnight", await book(await late(), at("22:30")) && await book(await late(), at("00:00", NEXT)));
    check("closing time can't", !(await book(await late(), at("01:00", NEXT))));
  } finally {
    for (const id of made) await db.delete(tenants).where(eq(tenants.id, id));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
