import { eq } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { appointments, calendarConnections, contacts, conversations, db, events, jobs, knowledgeFacts, messages, locations, tenants, type BusinessHours, type TenantSettings } from "@/server/db";
import { busiest, executeTool, type AgentContext } from "@/server/agent/tools";
import { openSlotsNote, partOfDay } from "@/server/agent/scheduling";
import { peopleFor } from "@/server/core/for-whom";
import { bookedFor, whoIsComing } from "@/server/features/booked-for";
import { calendarFeed } from "@/server/features/calendar-feed";
import { reminderText } from "@/server/features/reminders";
import { agreedSlot, pickedSlot } from "@/server/agent/voice-turn";
import { wantedService } from "@/server/core/services";
import { mainLocation } from "@/server/core/location";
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

    const leak = await (await business(every("09:00", "17:00"), { serviceMinutes: { "Boiler installation": 480, "Leak repair": 30 } }))("I've got a leak that needs repairing");
    await book(leak, at("09:00"), "service visit");
    const [half] = await db.select().from(appointments).where(eq(appointments.contactId, leak.contactId));
    check("the customer's own words still find the service", half?.endsAt.getTime() - half?.startsAt.getTime() === 30 * 60_000);
    const boilers = await business(every("08:00", "18:00"), { serviceMinutes: { "Boiler installation": 480 } });
    const repair = await boilers();
    await db.insert(knowledgeFacts).values({ tenantId: repair.tenant.id, category: "services", key: "Offered", value: "Boiler installation, Boiler repair" });
    await book(repair, at("09:00"), "Boiler repair");
    const [short] = await db.select().from(appointments).where(eq(appointments.contactId, repair.contactId));
    check("a service with no length isn't given a longer one's", short?.endsAt.getTime() - short?.startsAt.getTime() === 60 * 60_000);
    const broken = await boilers("my boiler needs a repair");
    await book(broken, at("09:00", NEXT), "service visit");
    const [visit] = await db.select().from(appointments).where(eq(appointments.contactId, broken.contactId));
    check("… nor when only the customer's own words say which it is", visit?.endsAt.getTime() - visit?.startsAt.getTime() === 60 * 60_000);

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

    const race = await business(every("09:00", "17:00")), [x, y] = [await race(), await race()];
    const raced = await Promise.all([book(x, at("11:00")), book(y, at("11:00"))]);
    check("two callers after the last place at once: only one gets it", raced.filter(Boolean).length === 1, String(raced));

    console.log("\nA time is booked only when it was chosen");
    const slot = (label: string) => ({ label, starts_at: label });
    const tuesday = ["10:00 AM", "10:30 AM", "12:00 PM", "2:00 PM", "4:00 PM"].map((c) => slot(`Tuesday 12 Jan, ${c}`));
    const offer = "I have Tuesday at 10 AM or Tuesday at 2 PM. Which suits you?";
    const turns = (...said: string[]) => [{ direction: "outbound", body: offer }, ...said.map((body) => ({ direction: "inbound", body }))];
    for (const [said, want] of [["Ten's good.", "10:00 AM"], ["Ten’s good", "10:00 AM"], ["Ten", "10:00 AM"], ["10 please", "10:00 AM"], ["Two, please.", "2:00 PM"], ["I'll take ten", "10:00 AM"], ["Two works", "2:00 PM"],
      ["Ten, my name is Sam", "10:00 AM"], ["The first one", "10:00 AM"], ["Four works", null], ["There are two of us", null], ["Two or three people", null], ["Not ten", null], ["Ten or two?", null]] as const)
      check(`'${said}' → ${want}`, (pickedSlot(tuesday, turns(said))?.label.split(", ")[1] ?? null) === want, String(pickedSlot(tuesday, turns(said))?.label));
    for (const [said, reply, want] of [["Actually, book me for 2 PM.", "Okay.", null], ["Can you book me for 2 PM?", "Okay.", "2:00 PM"], ["Don't book it yet.", "No problem.", null], ["Can you book me for Wednesday instead?", "Let me look.", null],
      ["Maybe the two o'clock, can you book me later?", "Of course.", null], ["Book it", offer, null], ["Sounds good", "You're booked for Tuesday at 2 PM.", "2:00 PM"], ["Ten please", "You're booked for Tuesday at 2 PM or 4 PM.", null]] as const)
      check(`'${said}' / '${reply}' → ${want}`, (agreedSlot(tuesday, said, reply)?.label.split(", ")[1] ?? null) === want, String(agreedSlot(tuesday, said, reply)?.label));

    console.log("\nWhich service they mean");
    const menu = ["Balayage", "Men's cut", "Root colour", "Blow-dry"];
    for (const [want, ...said] of [["Men's cut", "a mens cut please"], ["Root colour", "root color please"], [null, "I don't want a balayage, just a trim"], ["Blow-dry", "I had a balayage last year, can I get a blow dry"], ["Blow-dry", "How much is a balayage?", "Okay, a blow-dry then"]] as [string | null, ...string[]][])
      check(`'${said.join(" / ")}' → ${want}`, wantedService(said, menu) === want, String(wantedService(said, menu)));

    console.log("\nThe part of the day they asked for");
    check("an afternoon starts at noon", (await open(await one(), { part_of_day: "afternoon" }))[0] === "12:00");
    check("nothing in the evening: the day's open times instead", (await open(await one(), { part_of_day: "evening" })).length > 0);
    for (const [said, part] of [["Tuesday afternoon after school?", "afternoon"], ["Anything in the morning?", "morning"], ["Good morning, can I come in the evening?", "evening"], ["morning or afternoon, I don't mind", null], ["I can't do mornings", null], ["Good afternoon", null], ["Friday at 3", null], ["Mornings don’t work for me", null], ["no mornings please", null], ["anything but the morning", null], ["I work mornings", null], ["It broke this morning", null], ["Can I come this afternoon?", "afternoon"]] as const)
      check(`'${said}' → ${part}`, partOfDay(said) === part, String(partOfDay(said)));

    console.log("\nHours that aren't nine to five");
    const lunch = await business([...every("09:00", "12:00"), ...every("13:00", "17:00")]);
    check("no booking across a lunch break", !(await open(await lunch())).includes("11:30") && !(await book(await lunch(), at("12:00"))) && await book(await lunch(), at("13:00")));
    const late = await business(every("18:00", "01:00"));
    check("open past midnight", (await open(await late(), { part_of_day: "evening" })).includes("21:00"), String(await open(await late())));
    check("half past eleven can be booked, and midnight", await book(await late(), at("22:30")) && await book(await late(), at("00:00", NEXT)));
    check("open until 24:00 is until midnight", await book(await (await business(every("18:00", "24:00")))(), at("23:00")));
    check("a date that doesn't exist starts from today", (await open(await late(), { from_date: "2027-02-31", days: 2 })).length > 0);
    check("closing time can't", !(await book(await late(), at("01:00", NEXT))));

    console.log("\nWho it is for");
    const names = (...lines: string[]) => peopleFor(lines.map((l) => ({ direction: l.startsWith("A:") ? "outbound" : "inbound", body: l.replace(/^A: ?/, "") }))).map((p) => p.name || "the caller").join(", ");
    check("a service, a holiday or a street is nobody", ["Do you have a slot for Balayage?", "I need a cut for Christmas", "Can I book for Mill Road?"].every((s) => !peopleFor([{ direction: "inbound", body: s }], ["Balayage"]).length));
    for (const [want, ...lines] of [
      ["Leo", "Can I book my son Leo in for a check-up?"], ["Leo, Mia", "I need check-ups for Leo and Mia"], ["Leo, Mia", "Can I book Leo in?", "A: Booked.", "And Mia too, please"],
      ["Leo, Mia", "Could you get Leo in on Friday?", "And now Mia."], ["Emma", "It's for my daughter", "A: What's her name?", "Emma."], ["Emma", "Can my daughter have a trial lesson?", "Her name's Emma and she's seven"],
      ["Biscuit", "My dog needs a groom", "A: What’s your dog’s name?", "Biscuit"], ["son, daughter", "One for my son and one for my daughter"], ["dog, other dog", "A trim for my dog", "And one for my other dog"],
      ["Leo, the caller", "Can I book my son Leo in?", "And one for me as well"], ["Grace", "An appointment for my mother Grace, please"],
      ["", "Can I book a haircut for Saturday?"], ["", "Can you book that for me?"], ["", "My daughter Emma recommended you"], ["", "An appointment for Express Entry"], ["", "It's too cold in my son's room"], ["", "A slot for Tuesday please"],
      ["", "My name is Dana", "A: And what name should I put it under?", "Dana Reyes"], ["", "My dog bites, is that all right?"],
      ["Leo", "My son's name is Leo, can he come in?"], ["", "For my daughter's room, it's freezing"], ["", "Can I book in for Friday and Saturday?"], ["", "I'd like a quote for Root Colour"], ["", "Do you get Saturday bookings in January?"],
    ] as string[][]) check(`'${lines.at(-1)}' → ${want || "the caller"}`, names(...lines) === want, names(...lines));

    const says = async (ctx: AgentContext, ...lines: string[]) => {
      for (const l of lines) {
        const out = l.startsWith("A:");
        await db.insert(messages).values({ tenantId: ctx.tenant.id, conversationId: ctx.conversationId, direction: out ? "outbound" : "inbound", channel: "webchat", authorType: out ? "ai" : "contact", body: l.replace(/^A: ?/, "") });
      }
    };
    const diary = (ctx: AgentContext) => db.select().from(appointments).where(eq(appointments.contactId, ctx.contactId)).orderBy(appointments.startsAt);
    const note = async (ctx: AgentContext) => (await openSlotsNote(ctx, DATE))?.note ?? "";

    // Queued only: nothing here runs the worker, and the address can't exist.
    const clinic = await (await business(every("09:00", "17:00"), { webhooks: [{ url: "https://crm.invalid/", secret: "s" }] }))();
    await says(clinic, "Can I book my son Leo in for a check-up?");
    check("the agent is told whose it is", /next booking is for Leo/.test(await note(clinic)), (await note(clinic)).slice(-200));
    await executeTool(clinic, "book_appointment", { service: "Check-up", starts_at: at("09:00"), notes: "Sore tooth" });
    await says(clinic, "A: Leo is booked for 9:00 AM.", "And Mia too please");
    check("then that the next one is for Mia", /next booking is for Mia/.test(await note(clinic)));
    const same = await executeTool(clinic, "book_appointment", { service: "Check-up", starts_at: at("09:00") }) as { ok: boolean; error?: string };
    check("one at a time: Mia can't have Leo's time, and is offered the next ones", !same.ok && /Mia still has no booking/.test(same.error ?? "") && /10:00 AM or .*10:30 AM/.test(same.error ?? ""), same.error);
    await executeTool(clinic, "book_appointment", { service: "Check-up", starts_at: at("10:00") });
    const two = await diary(clinic);
    check("two bookings, each saying who for", two.length === 2 && two[0].notes === "For Leo. Sore tooth" && two[1].notes === "For Mia.", JSON.stringify(two.map((a) => a.notes)));
    check("the customer is still the parent", (await db.query.contacts.findFirst({ where: eq(contacts.id, clinic.contactId) }))?.displayName === "Sam Lee");
    check("asked again for either time, nothing is doubled", await book(clinic, at("10:00")) && await book(clinic, at("09:00")) && (await diary(clinic)).length === 2);
    check("the agent is told both are done", /Everyone they asked for is booked: Leo and Mia/.test(await note(clinic)));
    const feed = (await calendarFeed(clinic.tenant.id)).replace(/\r\n /g, "");
    check("the calendar names both", feed.includes("For Leo. Sore tooth") && feed.includes("For Mia."), feed);
    check("in the title, with who to ring", feed.includes("SUMMARY:Check-up — Leo (Sam Lee)") && feed.includes("SUMMARY:Check-up — Mia (Sam Lee)"), feed);
    check("a text to the parent says which child", (await Promise.all(two.map(bookedFor))).join() === "Leo,Mia");
    const text = (kind: "confirmation" | "day_before" | "same_day", person: string | null) => reminderText(kind, { business: "B", firstName: "Sam", service: "Check-up", when: two[0].startsAt, tz: TZ, customerConfirmed: false, person });
    check("in all three reminders", text("confirmation", "Leo").startsWith("B: Leo is booked for check-up on ") && text("day_before", "Leo").includes("your check-up for Leo is tomorrow") && text("same_day", "daughter").includes("for your check-up for your daughter. "), text("same_day", "daughter"));
    check("the customer's own reads as before", text("confirmation", null).startsWith("B: you're booked for check-up") && text("day_before", null).includes("your check-up is tomorrow"));
    check("no name given: whose daughter", whoIsComing("For their older daughter. Shy", "Sam Lee") === "Sam Lee's older daughter");
    check("other notes aren't taken for a name", ["For Friday. Ring first", "For Sale sign is outside.", "for Leo.", "Ring first. For Leo.", "", null].every((n) => whoIsComing(n, "Sam Lee") === "Sam Lee"));
    const sent = (await db.select().from(jobs).where(eq(jobs.tenantId, clinic.tenant.id))).filter((j) => j.type === "webhook_delivery").map((j) => (j.payload.event as { data: { booked_for: string; notes: string } }).data);
    check("the webhook says who each is for", sent.map((d) => `${d.booked_for}|${d.notes}`).sort().join() === "Leo|For Leo. Sore tooth,Mia|For Mia.", JSON.stringify(sent));
    check("the record of each booking names them too", (await db.select().from(events).where(eq(events.conversationId, clinic.conversationId))).filter((e) => e.type === "appointment_booked").map((e) => e.payload.for).sort().join() === "Leo,Mia");

    const groomer = await (await business(every("09:00", "17:00"), { bookingsAtOnce: 2 }))();
    await says(groomer, "Can I get a groom for Biscuit and Rolo?");
    check("two tables: both dogs at the same time", await book(groomer, at("09:00")) && await book(groomer, at("09:00")) && (await diary(groomer)).map((a) => a.notes).sort().join() === "For Biscuit.,For Rolo.");
    const both = await (await business(every("09:00", "17:00")))();
    await says(both, "Book my son Leo in please", "And one for me too");
    await book(both, at("09:00")); await book(both, at("10:00"));
    check("the parent's own has nobody else's name", (await diary(both)).map((a) => a.notes).join() === "For Leo.,", JSON.stringify((await diary(both)).map((a) => a.notes)));

    const kennel = await business(every("09:00", "17:00"), { bookingsAtOnce: 3 });
    const owner = await kennel();
    await db.insert(messages).values({ tenantId: owner.tenant.id, conversationId: owner.conversationId, direction: "inbound", channel: "webchat", authorType: "contact", body: "Can I get a groom for Biscuit and Rolo?" });
    await Promise.all([book(owner, at("09:00")), book(owner, at("09:00")), book(owner, at("09:00"))]);
    check("the same request arriving three times at once books each dog once", (await db.select().from(appointments).where(eq(appointments.contactId, owner.contactId))).map((a) => a.notes).sort().join() === "For Biscuit.,For Rolo.");

    const branches = await one(); await db.insert(locations).values({ tenantId: branches.tenant.id, name: "Zed Street", timezone: TZ, hours: [] });
    await db.update(locations).set({ phone: "+14165550000" }).where(eq(locations.id, branches.location!.id));
    check("saving a location doesn't change which one calls are booked into", (await mainLocation(branches.tenant.id))?.id === branches.location!.id);

    const friday = [{ label: "Friday 8 Jan, 9:00 AM", starts_at: "x" }, { label: "Friday 8 Jan, 10:00 AM", starts_at: "y" }];
    const call = [["outbound", "I have Friday at 9 AM or Friday at 10 AM. Which suits you?"], ["inbound", "Nine AM please"], ["outbound", "You're booked for Friday at 9 AM."], ["inbound", "And Mia too"]].map(([direction, body]) => ({ direction, body }));
    check("Leo's chosen time isn't taken as Mia's", pickedSlot(friday, [{ direction: "inbound", body: "Can I book my son Leo in?" }, ...call]) === null);
  } finally {
    for (const id of made) await db.delete(tenants).where(eq(tenants.id, id));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
