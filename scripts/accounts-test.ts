import { readdirSync, readFileSync } from "node:fs";
import { eq, like } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as inbox } from "@/app/api/inbox/route";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { GET as googleReturn } from "@/app/settings/google/callback/route";
import { GET as outlookReturn } from "@/app/settings/outlook/callback/route";
import { config, middleware } from "@/middleware";
import {
  acceptInvite, ACCOUNT_COOKIE, accountFor, cancelInvite, changePassword, invite, listPeople, newPasswordLink, readInvite, removeAccess, signIn,
} from "@/server/auth/accounts";
import { createSession, SESSION_COOKIE } from "@/server/auth/session";
import { BUSINESS_COOKIE, businessesFor, businessFor, getViewer, roleIn } from "@/server/auth/viewer";
import { accountInvites, accounts, accountSessions, contacts, conversations, db, messages, tenants } from "@/server/db";
import { testSlug } from "./test-tenant";

/**
 * People's own sign-ins: who gets in, and above all that nobody sees or
 * changes a business they weren't given.
 *
 *   npm run accounts:test
 */
process.env.LLM_PROVIDER = "scripted";
for (const k of Object.keys(process.env)) if (/^(TWILIO_|SMTP_)/.test(k)) delete process.env[k];
process.env.ADMIN_PASSWORD = "operator-password-for-tests";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail && !ok ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}
const PW = "correct horse battery", PW2 = "another long passphrase";
type Cookies = Record<string, string>;
const jar = (c: Cookies) => (name: string) => c[name];
const header = (c: Cookies) => ({ host: "app.local", cookie: Object.entries(c).map(([k, v]) => `${k}=${v}`).join("; ") });

async function main() {
  const base = await testSlug("accounts-test"), domain = `${base}.example`;
  const mail = (who: string) => `${who}@${domain}`;
  process.env.TENANT_SLUG = `${base}-a`;
  const business = async (x: string) => {
    const [t] = await db.insert(tenants).values({ name: `Business ${x}`, slug: `${base}-${x}`, country: "US" }).returning();
    const [contact] = await db.insert(contacts).values({ tenantId: t.id, displayName: `Customer of ${x}`, primaryPhone: "+16175550199" }).returning();
    const [convo] = await db.insert(conversations).values({ tenantId: t.id, contactId: contact.id, channel: "webchat" }).returning();
    const [draft] = await db.insert(messages).values({ tenantId: t.id, conversationId: convo.id, direction: "outbound", channel: "webchat", authorType: "ai", body: "Hi", status: "held_for_review", meta: {} }).returning();
    return { t, contact, convo, draft };
  };
  const join = async (tenantId: string, who: string, role: string, password = PW) => {
    const i = await invite(tenantId, mail(who), role, null);
    if (!i.ok) throw new Error(i.error);
    const r = await acceptInvite(i.token, password);
    if (!r.ok) throw new Error(r.error);
    return { cookie: { [ACCOUNT_COOKIE]: r.token } as Cookies, token: r.token, id: (await accountFor(r.token))!.id };
  };
  const act = async (c: Cookies, body: object) => (await inbox(new Request("http://app.local/api/inbox", { method: "POST", headers: header(c), body: JSON.stringify(body) }))).status;

  try {
    const a = await business("a"), b = await business("b");

    console.log("\nInvitations");
    const ann = await join(a.t.id, "ann", "owner");
    check("the person invited signs in and sees that business", (await businessFor("owner", jar(ann.cookie)))?.tenant.id === a.t.id);
    const stored = (await db.query.accounts.findFirst({ where: eq(accounts.id, ann.id) }))!;
    check("the password and cookie are stored only as hashes", stored.passwordHash.startsWith("scrypt$") && !stored.passwordHash.includes(PW) &&
      !(await db.query.accountSessions.findFirst({ where: eq(accountSessions.tokenHash, ann.token) })));
    const once = await invite(b.t.id, mail("bob"), "owner", null); if (!once.ok) throw 0;
    const race = await Promise.all([acceptInvite(once.token, PW), acceptInvite(once.token, PW2)]);
    check("a link works once, even opened twice at the same moment", race.filter((r) => r.ok).length === 1 && !(await readInvite(once.token)));
    const bobPw = race[0].ok ? PW : PW2;
    const weak = await invite(b.t.id, mail("weak"), "staff", null); if (!weak.ok) throw 0;
    check("a short password is refused and the link still works", !(await acceptInvite(weak.token, "short")).ok && (await readInvite(weak.token))?.kind === "create");
    const again = await invite(b.t.id, mail("weak").toUpperCase(), "staff", null); if (!again.ok) throw 0;
    check("inviting again replaces the first link", !(await readInvite(weak.token)) && Boolean(await readInvite(again.token)));
    await cancelInvite(a.t.id, (await listPeople(b.t.id)).waiting[0].id);
    check("another business can't cancel it", Boolean(await readInvite(again.token)));
    await cancelInvite(b.t.id, (await listPeople(b.t.id)).waiting[0].id);
    check("its own can", !(await readInvite(again.token)));
    const late = await invite(b.t.id, mail("late"), "staff", null); if (!late.ok) throw 0;
    await db.update(accountInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(accountInvites.email, mail("late")));
    check("an old link doesn't work", !(await acceptInvite(late.token, PW)).ok && !(await readInvite(late.token)));
    check("nonsense is refused", !(await acceptInvite("x", PW)).ok && !(await invite(a.t.id, "nope", "staff", null)).ok && !(await invite(a.t.id, mail("x"), "admin", null)).ok);

    console.log("\nA rival can't get in through an invitation");
    const trap = await invite(b.t.id, mail("ann"), "owner", null); if (!trap.ok) throw 0;
    check("inviting someone who has an account asks for their password", (await readInvite(trap.token))?.kind === "join");
    check("whoever made the link can't choose a new one", !(await acceptInvite(trap.token, "attacker passphrase")).ok && (await accountFor(ann.token)) !== null);
    check("and the link survives a wrong guess", Boolean(await readInvite(trap.token)));
    const both = await acceptInvite(trap.token, PW); if (!both.ok) throw new Error(both.error);
    const annBoth = { [ACCOUNT_COOKIE]: both.token };
    const viewer = (await getViewer(jar(annBoth)))!;
    check("with their own password they have both businesses", (await businessesFor(viewer)).length === 2);

    console.log("\nChoosing a business");
    check("the one chosen is used", (await businessFor("owner", jar({ ...annBoth, [BUSINESS_COOKIE]: b.t.slug })))?.tenant.id === b.t.id);
    const bob = await signIn(mail("bob"), bobPw); if (!bob.ok) throw new Error(bob.error);
    const bobC = { [ACCOUNT_COOKIE]: bob.token };
    check("choosing somebody else's gets your own", (await businessFor("owner", jar({ ...bobC, [BUSINESS_COOKIE]: a.t.slug })))?.tenant.id === b.t.id);
    check("no role there", (await roleIn((await getViewer(jar(bobC)))!, a.t.id)) === null);
    check("no cookie, or a made-up one, is nobody", (await getViewer(jar({}))) === null && (await getViewer(jar({ [ACCOUNT_COOKIE]: "A".repeat(43) }))) === null && (await businessFor("staff", jar({ [BUSINESS_COOKIE]: a.t.slug }))) === null);

    console.log("\nThe inbox API");
    const sam = await join(a.t.id, "sam", "staff");
    const theirs = [
      { action: "takeover", conversationId: a.convo.id }, { action: "release", conversationId: a.convo.id }, { action: "reply", conversationId: a.convo.id, body: "x" },
      { action: "approve_draft", messageId: a.draft.id }, { action: "discard_draft", messageId: a.draft.id }, { action: "erase_contact", contactId: a.contact.id },
    ];
    const refused = await Promise.all(theirs.map((x) => act(bobC, x)));
    check("every action on another business's record is refused", refused.every((s) => s === 404), refused.join());
    const mixed = await Promise.all([
      act(bobC, { action: "discard_draft", messageId: a.draft.id, conversationId: b.convo.id, contactId: b.contact.id }),
      act(bobC, { action: "erase_contact", contactId: a.contact.id, conversationId: b.convo.id, messageId: b.draft.id }),
      act(bobC, { action: "takeover", conversationId: a.convo.id, messageId: b.draft.id, tenantId: b.t.id }),
    ]);
    check("nor by naming one of their own beside it", mixed.every((s) => s === 404), mixed.join());
    const untouched = await db.query.messages.findFirst({ where: eq(messages.id, a.draft.id) });
    const thread = await db.query.conversations.findFirst({ where: eq(conversations.id, a.convo.id) });
    check("and nothing changed", untouched?.status === "held_for_review" && thread?.aiPaused === false && Boolean(await db.query.contacts.findFirst({ where: eq(contacts.id, a.contact.id) })));
    check("staff can take over a thread but not erase a person", (await act(sam.cookie, theirs[0])) === 200 && (await act(sam.cookie, theirs[5])) === 404);
    check("nobody signed in is 401, bad ids 404, unknown actions 400", (await act({}, theirs[0])) === 401 && (await act(bobC, { action: "takeover", conversationId: "x" })) === 404 && (await act(bobC, { action: "drop" })) === 400);
    const operator = { [SESSION_COOKIE]: await createSession(process.env.ADMIN_PASSWORD!) };
    check("the operator can use any of them", (await act(operator, { action: "takeover", conversationId: b.convo.id })) === 200);
    check("owners can erase", (await act(annBoth, { action: "erase_contact", contactId: b.contact.id })) === 200);

    console.log("\nRoles");
    check("staff are refused what owners may do", (await businessFor("staff", jar(sam.cookie)))?.role === "staff" && (await businessFor("owner", jar(sam.cookie))) === null);
    const ret = (c: Cookies) => googleReturn(new NextRequest("http://app.local/settings/google/callback?code=x&state=y", { headers: header(c) }));
    check("the Google return page refuses staff and strangers", (await ret(sam.cookie)).status === 401 && (await ret({})).status === 401 && (await ret(ann.cookie)).status === 303);
    const ms = (c: Cookies) => outlookReturn(new NextRequest("http://app.local/settings/outlook/callback?code=x&state=y", { headers: header(c) }));
    check("so does the Microsoft one", (await ms(sam.cookie)).status === 401 && (await ms({})).status === 401 && (await ms(ann.cookie)).status === 303);

    console.log("\nAt the door");
    const go = (path: string, c: Cookies) => middleware(new NextRequest(`http://app.local${path}`, { headers: header(c) }));
    const through = (r: Response) => r.headers.get("x-middleware-next") === "1";
    const own = await Promise.all(["/dashboard", "/inbox", "/settings", "/results", "/audience", "/account", "/billing", "/api/inbox"].map((p) => go(p, ann.cookie)));
    check("an account reaches the business pages", own.every(through));
    const shut = await Promise.all(["/admin", "/prospects", "/demos", "/setup", "/setup/done", "/voice"].map((p) => go(p, ann.cookie)));
    check("but never the operator's", shut.every((r) => r.status === 307 && r.headers.get("location")!.endsWith("/dashboard")));
    check("nor the voice API", (await go("/api/voice/turn", ann.cookie)).status === 401);
    const op = await Promise.all(["/admin", "/prospects", "/setup", "/api/voice/turn", "/dashboard"].map((p) => go(p, operator)));
    check("the operator reaches all of it", op.every(through));
    check("a cookie of the wrong shape doesn't", (await go("/dashboard", { [ACCOUNT_COOKIE]: "x" })).status === 307);
    check("the middleware runs on /account", config.matcher.includes("/account/:path*"));

    console.log("\nSigning in and out");
    const form = (fields: Record<string, string>, c: Cookies = {}) => {
      const f = new URLSearchParams({ next: "/inbox", ...fields });
      return login(new Request("http://app.local/api/auth/login", { method: "POST", headers: header(c), body: f }));
    };
    const ok = await form({ email: mail("sam").toUpperCase(), password: PW }), set = ok.headers.getSetCookie();
    const mine = set.find((x) => x.startsWith(`${ACCOUNT_COOKIE}=`)) ?? "";
    check("the form signs them in, whatever the capitals", ok.headers.get("location") === "http://app.local/inbox" && /HttpOnly/i.test(mine) && /SameSite=lax/i.test(mine));
    check("and drops an operator sign-in left in that browser", set.some((x) => x.startsWith(`${SESSION_COOKIE}=;`)));
    const [bad, unknown] = await Promise.all([form({ email: mail("sam"), password: "wrong one here" }), form({ email: mail("nobody"), password: "wrong one here" })]);
    check("a wrong password and an unknown email look the same", bad.headers.get("location") === unknown.headers.get("location") && bad.headers.get("location")!.includes("no-match") && !bad.headers.getSetCookie().length);
    const asOperator = await form({ email: mail("sam"), password: process.env.ADMIN_PASSWORD! });
    check("the operator's password opens nobody's account", asOperator.headers.get("location")!.includes("no-match"));
    const out = mine.split(";")[0].split("=")[1];
    await logout(new NextRequest("http://app.local/api/auth/logout", { method: "POST", headers: header({ [ACCOUNT_COOKIE]: out }) }));
    check("signing out ends it on the server too", (await accountFor(out)) === null);

    console.log("\nGuessing");
    const guesses = await Promise.all(Array.from({ length: 14 }, (_, i) => signIn(mail("sam"), `wrong guess ${i}`)));
    check("ten tries, then even the right password waits", guesses.every((r) => !r.ok) && !(await signIn(mail("sam"), PW)).ok && (await db.query.accounts.findFirst({ where: eq(accounts.id, sam.id) }))?.failedLogins === 10);
    check("someone already signed in stays so", (await accountFor(sam.token)) !== null);
    await db.update(accounts).set({ failedAt: new Date(Date.now() - 16 * 60_000) }).where(eq(accounts.id, sam.id));
    check("after 15 minutes it works again", (await signIn(mail("sam"), PW)).ok);

    console.log("\nPasswords");
    check("changing it needs the current one", !(await changePassword(ann.id, "not my password", PW2)).ok);
    const changed = await changePassword(ann.id, PW, PW2);
    check("and signs out everywhere else", changed.ok && (await accountFor(ann.token)) === null && (await accountFor(changed.token)) !== null);
    check("the operator's link must come from a business they're in", !(await newPasswordLink(b.t.id, sam.id)).ok);
    const reset = await newPasswordLink(a.t.id, sam.id); if (!reset.ok) throw 0;
    const fresh = await acceptInvite(reset.token, PW2);
    check("a new-password link works once, and ends old sessions", fresh.ok && (await accountFor(sam.token)) === null && (await signIn(mail("sam"), PW2)).ok && !(await acceptInvite(reset.token, PW)).ok);

    console.log("\nTaking access away");
    const bobId = (await accountFor(bob.token))!.id;
    check("another business can't remove someone", (await removeAccess(a.t.id, bobId, false)).ok && (await accountFor(bob.token)) !== null);
    await Promise.all([removeAccess(b.t.id, bobId, false), removeAccess(b.t.id, ann.id, false)]);
    check("two owners removing each other leaves one", (await listPeople(b.t.id)).people.filter((p) => p.role === "owner").length === 1);
    const left = (await listPeople(b.t.id)).people[0];
    check("the last owner can't be removed by an owner", !(await removeAccess(b.t.id, left.id, false)).ok);
    const samC = { [ACCOUNT_COOKIE]: fresh.ok ? fresh.token : "" };
    check("before removal they're in", (await businessFor("staff", jar(samC))) !== null);
    await removeAccess(a.t.id, sam.id, false);
    check("removal works at once, and an account with nothing left is deleted", (await getViewer(jar(samC))) === null && !(await db.query.accounts.findFirst({ where: eq(accounts.id, sam.id) })));

    console.log("\nA removed owner stays out");
    const liv = await join(a.t.id, "liv", "owner");
    const [self, staffer] = [await invite(a.t.id, mail("liv2"), "owner", liv.id), await invite(a.t.id, mail("new-hire"), "staff", ann.id)];
    if (!self.ok || !staffer.ok) throw 0;
    await removeAccess(a.t.id, liv.id, false);
    check("a link they made for themselves earlier is dead", !(await acceptInvite(self.token, PW)).ok);
    check("someone else's invitation still works", Boolean(await readInvite(staffer.token)));
    check("and they can't make another", !(await invite(a.t.id, mail("liv3"), "owner", liv.id)).ok);

    console.log("\nEvery page and action asks");
    const files = (readdirSync("src/app", { recursive: true }) as string[]).map((f) => f.replaceAll("\\", "/"));
    const read = (f: string) => readFileSync(`src/app/${f}`, "utf8");
    const pages = files.filter((f) => /^(dashboard|inbox|settings|results|audience|billing)\/(.*\/)?page\.tsx$/.test(f));
    check("owner pages", pages.length >= 5 && pages.every((f) => /await pageBusiness\(/.test(read(f))), pages.filter((f) => !/await pageBusiness\(/.test(read(f))).join());
    const ours = files.filter((f) => /^(admin|prospects|demos|setup|voice)\/(.*\/)?page\.tsx$/.test(f));
    check("the operator's own pages", ours.length === 7 && ours.every((f) => /await pageOperator\(/.test(read(f))), ours.filter((f) => !/await pageOperator\(/.test(read(f))).join());
    const voice = files.filter((f) => /^api\/voice\/.*route\.ts$/.test(f)).flatMap((f) => read(f).split(/(?=^export async function )/m).slice(1).filter((fn) => !/^[^\n]*\n  const refused = await refuseUnlessOperator\(\);\n  if \(refused\) return refused;/.test(fn)).map(() => f));
    check("every voice route, before anything else", voice.length === 0, voice.join());
    const open = files.filter((f) => /\.tsx?$/.test(f) && /^["']use server["']/m.test(read(f))).flatMap((f) =>
      read(f).split(/(?=^export async function )/m).slice(1)
        .filter((fn) => !/await (requireBusiness|requireOwner|tenantOrThrow|store|getViewer)\(/.test(fn)).map((fn) => `${f}:${fn.match(/function (\w+)/)![1]}`));
    check("server actions, except opening an invitation", open.join() === "join/[token]/actions.ts:join", open.join());
    const loose = files.filter((f) => /\.tsx?$/.test(f) && /currentTenantSlug/.test(read(f)));
    check("no page picks the business from the environment", loose.length === 0, loose.join());
    check("only the owner sees Settings, billing and the customer finder", ["settings", "audience", "billing"].every((d) => /pageBusiness\("[^"]+", "owner"\)/.test(read(`${d}/page.tsx`)) && /requireBusiness\("owner"\)/.test(read(`${d}/actions.ts`))));
  } finally {
    await db.delete(tenants).where(like(tenants.slug, `${base}-%`));
    await db.delete(accounts).where(like(accounts.email, `%@${domain}`));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
