import { readFileSync } from "node:fs";
import { eq, like } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as login } from "@/app/api/auth/login/route";
import { config, middleware } from "@/middleware";
import { acceptInvite, ACCOUNT_COOKIE, invite } from "@/server/auth/accounts";
import { createSession, SESSION_COOKIE } from "@/server/auth/session";
import { getViewer } from "@/server/auth/viewer";
import {
  accounts, appointments, billing, calendarConnections, channelAccounts, contacts, conversations, db, jobs, leads, messages, staff, tenants,
} from "@/server/db";
import { adminOverview, pretendKind, services } from "@/server/queries/admin";
import { testSlug } from "./test-tenant";

/**
 * The operator's view of every business: that the counts are right, that
 * nothing about a customer is in it, and that only the operator gets it.
 *
 *   npm run admin:test
 */
for (const k of Object.keys(process.env)) if (/^(TWILIO_|SMTP_|STRIPE_)/.test(k)) delete process.env[k];
process.env.ADMIN_PASSWORD = "operator-password-for-tests";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail && !ok ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), DAY = 1440;

async function main() {
  const base = await testSlug("admin-test"), SECRET = "Zebedee Quillfeather", WORDS = "my secret words";
  const business = async (x: string, settings = {}) => (await db.insert(tenants).values({ name: `Admin ${x}`, slug: `${base}-${x}`, country: "GB", vertical: "pet_care", settings }).returning())[0];
  try {
    const before = (await adminOverview()).totals;
    const busy = await business("busy"), idle = await business("idle"), fine = await business("fine"), demo = await business("demo", { demo: {} });
    const person = async (tenantId: string, more = {}) => (await db.insert(contacts).values({ tenantId, displayName: SECRET, primaryPhone: "+447700900123", ...more }).returning())[0];
    const talk = async (tenantId: string, contactId: string, minutes: number, more: Partial<typeof conversations.$inferInsert> = {}) =>
      (await db.insert(conversations).values({ tenantId, contactId, channel: "sms", createdAt: ago(minutes), lastMessageAt: ago(minutes), ...more }).returning())[0];
    const say = (c: { id: string; tenantId: string }, minutes: number, more: Partial<typeof messages.$inferInsert> = {}) =>
      db.insert(messages).values({ tenantId: c.tenantId, conversationId: c.id, direction: "inbound", channel: "sms", authorType: "contact", body: WORDS, createdAt: ago(minutes), ...more });
    const p = await person(busy.id), stopped = await person(busy.id, { primaryPhone: "+447700900124", doNotContact: true });

    await talk(busy.id, p.id, 60, { channel: "voice" });
    await talk(busy.id, p.id, 10 * DAY, { channel: "voice" });
    await talk(busy.id, p.id, 40 * DAY);
    await talk(busy.id, p.id, 5, { channel: "voice", externalThreadId: "browser_1" });
    const waits = await talk(busy.id, p.id, 180, { aiPaused: true }); await say(waits, 180);
    const held = await talk(busy.id, p.id, 180); await say(held, 181); await say(held, 180, { direction: "outbound", authorType: "ai", status: "held_for_review" });
    const answered = await talk(busy.id, p.id, 180, { aiPaused: true }); await say(answered, 180); await say(answered, 170, { direction: "outbound", authorType: "human", status: "sent" });
    const recent = await talk(busy.id, p.id, 20, { aiPaused: true }); await say(recent, 20);
    const handled = await talk(busy.id, p.id, 180); await say(handled, 180);
    const stop = await talk(busy.id, stopped.id, 180, { aiPaused: true }); await say(stop, 180);
    await say(handled, 100, { direction: "outbound", authorType: "ai", status: "failed" });
    await db.insert(leads).values([{ tenantId: busy.id, contactId: p.id, sourceChannel: "sms" }, { tenantId: busy.id, contactId: p.id, sourceChannel: "sms", createdAt: ago(10 * DAY) }]);
    const visit = { tenantId: busy.id, contactId: p.id, service: "x", startsAt: new Date(), endsAt: new Date() };
    await db.insert(appointments).values([visit, { ...visit, status: "cancelled" }]);
    await db.insert(jobs).values([
      { tenantId: busy.id, type: "admin_test", runAt: ago(30) }, { tenantId: busy.id, type: "admin_test", runAt: ago(-30) }, { tenantId: busy.id, type: "admin_test", runAt: ago(30), status: "done" },
      { tenantId: busy.id, type: "admin_test", runAt: ago(30), status: "dead" },
    ]);
    await db.insert(calendarConnections).values({ tenantId: busy.id, refreshToken: "sealed-token", status: "reconnect" });
    await db.insert(billing).values({ tenantId: busy.id, live: true, status: "past_due" });
    await db.insert(channelAccounts).values({ tenantId: fine.id, channel: "sms", externalAccountId: `+1admin${process.pid}` });
    await db.insert(staff).values({ tenantId: fine.id, email: "a@b.c", name: SECRET, phone: "+447700900125" });
    await talk(demo.id, (await person(demo.id)).id, 60);

    console.log("\nOne row for each business");
    const view = await adminOverview(), row = (slug: string) => [...view.real, ...view.pretend].find((r) => r.slug === slug)!;
    const b = row(busy.slug), problem = (r: typeof b, text: string) => r.problems.find((x) => x.what.includes(text))?.count ?? 0;
    check("calls, without the ones we made from the voice page", b.calls.join() === "1,2", b.calls.join());
    check("chats, last 7 and 30 days", b.chats.join() === "6,6", b.chats.join());
    check("leads", b.leads.join() === "1,2", b.leads.join());
    check("bookings, without cancelled ones", b.bookings.join() === "1,1", b.bookings.join());
    check("nothing yet is zero and no date, not missing", row(idle.slug).calls.join() === "0,0" && row(idle.slug).lastActivity === null);
    check("the kind is readable", b.kind === "pet care" && b.country === "GB");
    check("our own request list isn't a business", ![...view.real, ...view.pretend].some((r) => r.slug === (process.env.OPERATOR_TENANT_SLUG ?? "_leadgen")));

    console.log("\nWhat needs attention");
    check("two are waiting: unanswered, and a held reply", problem(b, "waiting") === 2, JSON.stringify(b.problems));
    check("overdue work, and work given up on", problem(b, "overdue") === 1 && problem(b, "given up") === 1);
    check("a failed message", problem(b, "failed to send") === 1);
    check("a calendar to connect again", problem(b, "calendar again") === 1);
    check("a failed payment", problem(b, "payment") === 1);
    check("no number and nobody to alert", problem(b, "no phone number") === 1 && problem(b, "nobody to alert") === 1);
    check("a business with both has neither problem", row(fine.slug).problems.length === 0, JSON.stringify(row(fine.slug).problems));

    console.log("\nStatus");
    check("no way to reach it is still being set up", row(idle.slug).status === "Setting up");
    check("reachable with nothing this week is quiet", row(fine.slug).status === "Quiet");
    await talk(fine.id, (await person(fine.id)).id, 60);
    check("and live once somebody gets in touch", (await adminOverview()).pretend.find((r) => r.slug === fine.slug)?.status === "Live");

    console.log("\nReal numbers only");
    check("demos and test businesses are marked and kept apart", row(demo.slug).pretend === "Demo" && b.pretend === "Test" && !view.real.some((r) => r.slug.startsWith(base)));
    check("and change no total", JSON.stringify(view.totals) === JSON.stringify(before));
    check("seed businesses are made up, a client isn't", pretendKind({ slug: "northside-hvac", settings: {} }) === "Test" && pretendKind({ slug: "smiths-garage", settings: null }) === null && pretendKind({ slug: "test-valley-vets", settings: {} }) === null);

    console.log("\nNothing private");
    const all = JSON.stringify(view);
    check("no customer's name, number or words, no staff name, no token", ![SECRET, "7700900", WORDS, "sealed-token", "a@b.c"].some((x) => all.includes(x)));
    const keep = process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_API_KEY = "sk-very-private-value";
    const listed = services();
    check("services are yes or no, never any part of a key", listed.find((x) => x.name.startsWith("Claude"))?.ready === true && !JSON.stringify(listed).includes("private") && !listed.find((x) => x.name.startsWith("Calls"))!.ready);
    if (keep === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = keep;

    console.log("\nOnly the operator");
    const header = (c: Record<string, string>) => ({ host: "app.local", cookie: Object.entries(c).map(([k, v]) => `${k}=${v}`).join("; ") });
    const operator = { [SESSION_COOKIE]: await createSession(process.env.ADMIN_PASSWORD!) };
    const account = async (role: string) => {
      const i = await invite(busy.id, `${role}@${base}.example`, role, null); if (!i.ok) throw new Error(i.error);
      const r = await acceptInvite(i.token, "correct horse battery"); if (!r.ok) throw new Error(r.error);
      return { [ACCOUNT_COOKIE]: r.token };
    };
    const owner = await account("owner"), member = await account("staff");
    const go = (c: Record<string, string>) => middleware(new NextRequest("http://app.local/admin", { headers: header(c) }));
    check("at the door: the operator passes, owners and staff go to their own dashboard", (await go(operator)).headers.get("x-middleware-next") === "1" &&
      (await Promise.all([go(owner), go(member)])).every((r) => r.headers.get("location")?.endsWith("/dashboard")));
    check("and nobody gets the sign-in page", (await go({})).headers.get("location")!.includes("/login") && config.matcher.includes("/admin/:path*"));
    const kind = async (c: Record<string, string>) => (await getViewer((n) => c[n]))?.kind;
    check("what the page and its action ask says the same", (await kind(operator)) === "operator" && (await kind(owner)) === "account" && (await kind(member)) === "account" && (await kind({})) === undefined);
    check("an account wins over an operator sign-in left in the same browser", (await kind({ ...operator, ...owner })) === "account");
    const read = (f: string) => readFileSync(`src/app/${f}`, "utf8");
    const unguarded = ["admin", "prospects", "demos", "setup", "setup/done"].filter((d) => !/export default async function[^]*?\{\n  await pageOperator\(/.test(read(`${d}/page.tsx`)));
    check("every operator page asks before it does anything else", unguarded.length === 0, unguarded.join());
    check("opening a business asks too", /openBusiness[^]*?\{\n  if \(\(await getViewer\(\)\)\?\.kind !== "operator"\) redirect/.test(read("admin/actions.ts")));
    const sign = async (next: string) => (await login(new Request("http://app.local/api/auth/login", { method: "POST", body: new URLSearchParams({ password: process.env.ADMIN_PASSWORD!, next }) }))).headers.get("location");
    check("signing in as the operator lands here, unless they were going somewhere", (await sign("/dashboard")) === "http://app.local/admin" && (await sign("/prospects")) === "http://app.local/prospects");
  } finally {
    await db.delete(tenants).where(like(tenants.slug, `${base}-%`));
    await db.delete(accounts).where(like(accounts.email, `%@${base}.example`));
    await db.delete(jobs).where(eq(jobs.type, "admin_test"));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
