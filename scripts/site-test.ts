import { createServer } from "node:net";
import { eq } from "drizzle-orm";
import { db, events, tenants } from "@/server/db";
import { listDemoRequests, notifyDemoRequest } from "@/server/features/demo-request";
import { resetRateLimits } from "@/server/features/webchat";
import { resetEmailTransport } from "@/server/channels/email";
import { POST } from "@/app/api/demo-request/route";
import { callFor, KINDS } from "@/app/_site/kinds";
import { TRADES } from "@/server/features/demo-request";
import sitemap from "@/app/sitemap";
import { testSlug } from "./test-tenant";

/**
 * The public site's demo request form, end to end against Postgres.
 *
 *   npm run site:test
 */
for (const k of Object.keys(process.env)) if (k.startsWith("TWILIO_")) delete process.env[k];
delete process.env.SMTP_HOST;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

const good = {
  name: "Sam Ortiz", business: "Ortiz Plumbing", trade: "Plumbing", city: "Dayton", email: "sam@example.com",
  phone: "", message: "", fax_number: "",
};
const post = (body: unknown, ip = "198.51.100.1") => POST(new Request("http://localhost/api/demo-request", {
  method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
  headers: { "content-type": "application/json", "x-forwarded-for": ip },
}));

async function main() {
  console.log("\nPages for kinds of business");
  const words = KINDS.map((k) => JSON.stringify({ ...k, call: callFor(k) }));
  check("each has its own address, title and description", ["slug", "title", "description", "headline"].every((key) => new Set(KINDS.map((k) => k[key as "slug"])).size === KINDS.length));
  check("each form opens on a kind the form accepts", KINDS.every((k) => (TRADES as readonly string[]).includes(k.form)));
  check("each call starts with the caller, and ends with Leadgen booking it", KINDS.every((k) => callFor(k).length % 2 === 0 && /booked/.test(callFor(k).at(-1)!)));
  const claims = words.filter((w) => /\b(?:guarantee|never miss|trusted by|our customers|\d+ ?%|award|leading|24\/7)/i.test(w));
  check("no promise, statistic or customer that doesn't exist", claims.length === 0, claims.map((w) => w.slice(0, 40)).join());
  check("search descriptions fit", KINDS.every((k) => k.description.length <= 160), KINDS.filter((k) => k.description.length > 160).map((k) => k.slug).join());
  check("all are in the sitemap", KINDS.every((k) => sitemap().some((x) => x.url.endsWith(`/for/${k.slug}`))));

  const slug = await testSlug("site-test");
  process.env.OPERATOR_TENANT_SLUG = slug;
  await db.delete(tenants).where(eq(tenants.slug, slug));
  // Anything that tries to send mail while SMTP_HOST is unset would have to come here.
  let connections = 0;
  const smtp = createServer((c) => { connections++; c.destroy(); });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  process.env.SMTP_PORT = String((smtp.address() as { port: number }).port);
  process.env.EMAIL_FROM = "site-test@example.com";

  try {
    console.log("\nValidation");
    check("nothing stored yet lists as empty", (await listDemoRequests()).length === 0);
    const empty = await post({});
    const e = await empty.json();
    check("an empty form is refused, with an error for each required field",
      empty.status === 400 && Object.keys(e.fields).sort().join() === "business,city,email,name,trade", JSON.stringify(e.fields));
    const field = async (patch: object) => Object.keys((await (await post({ ...good, ...patch })).json()).fields ?? {}).join();
    check("a bad email", (await field({ email: "sam@nowhere" })) === "email");
    check("a trade not on the list", (await field({ trade: "Roofing" })) === "trade");
    check("a name that is only spaces", (await field({ name: "   " })) === "name");
    check("a phone with too few digits", (await field({ phone: "555" })) === "phone");
    check("a message over 2000 characters", (await field({ message: "x".repeat(2001) })) === "message");
    check("a field that isn't text", (await field({ city: { a: 1 } })) === "city");
    check("a body that isn't JSON", (await post("{nope")).status === 400);
    check("a null body", (await post("null")).status === 400);
    check("none of those were stored", (await listDemoRequests()).length === 0);

    console.log("\nHoneypot");
    const bot = await post({ ...good, fax_number: "http://spam.example" });
    check("a filled trap looks like success", bot.status === 200 && (await bot.json()).ok === true);
    check("… and stores nothing", (await listDemoRequests()).length === 0);

    console.log("\nA real request");
    const markup = `<script>alert("x")</script> & <b>'hi'</b>`;
    const ok = await post({ ...good, name: "  Sam \n Ortiz ", phone: "(937) 555-0142", message: `${markup}\u0000\nSecond line` });
    check("is accepted", ok.status === 200);
    const [saved] = await listDemoRequests();
    check("is stored and listed", saved?.business === "Ortiz Plumbing" && saved.email === "sam@example.com" && saved.at instanceof Date);
    check("names are kept on one line", saved?.name === "Sam Ortiz", saved?.name);
    check("markup is stored as the text it was", saved?.message === `${markup}\nSecond line`, saved?.message);
    check("the honeypot field and IP are not stored", !/fax_number|198\.51/.test(JSON.stringify(saved)));
    await post({ ...good, business: "Second Co" });
    check("newest first", (await listDemoRequests())[0].business === "Second Co");
    check("the limit is respected", (await listDemoRequests(1)).length === 1);

    console.log("\nA plain form post, before the page's script loads");
    const plain = (fields: Record<string, string>) => POST(new Request("http://localhost/api/demo-request", {
      method: "POST", body: new URLSearchParams(fields), headers: { "x-forwarded-for": "198.51.100.2" },
    }));
    const r = await plain({ ...good, business: "Plain Post Co" });
    check("is stored and sent back to the page", r.status === 303 && r.headers.get("location") === "/?demo=sent#demo" &&
      (await listDemoRequests())[0].business === "Plain Post Co");
    check("a bad one is sent back as invalid", (await plain({})).headers.get("location") === "/?demo=invalid#demo");

    console.log("\nRate limit");
    resetRateLimits();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await post(good, "203.0.113.9")).status);
    check("five an hour from one address, then 429", statuses.join() === "200,200,200,200,200,429", statuses.join());
    const before = (await listDemoRequests()).length;
    await post(good, "203.0.113.9");
    check("a refused one is not stored", (await listDemoRequests()).length === before);
    check("another address still gets through", (await post(good, "203.0.113.10")).status === 200);
    for (let i = 0; i < 8; i++) await post({ ...good, email: "typo" }, "203.0.113.11");
    check("failed attempts don't use up the allowance", (await post(good, "203.0.113.11")).status === 200);

    console.log("\nNo sending without SMTP");
    const quiet = await notifyDemoRequest(saved);
    check("notify does nothing", !quiet.sent && quiet.reason === "email not configured", quiet.reason);
    check("no mail connection was opened by any request above", connections === 0, `${connections}`);

    console.log("\nA mail server that fails");
    process.env.SMTP_HOST = "127.0.0.1"; // the local socket above, which hangs up
    resetEmailTransport();
    const failed = await notifyDemoRequest(saved);
    check("is reported, not thrown", !failed.sent && Boolean(failed.reason), failed.reason);
    check("the local server was the one contacted", connections > 0);
    check("the request is still accepted and stored",
      (await post({ ...good, business: "Mail Down Co" }, "203.0.113.12")).status === 200 &&
      (await listDemoRequests())[0].business === "Mail Down Co");

    const tenant = await db.query.tenants.findFirst({ where: eq(tenants.slug, slug) });
    const types = new Set((await db.query.events.findMany({ where: eq(events.tenantId, tenant!.id) })).map((ev) => ev.type));
    check("nothing but the requests was recorded", [...types].join() === "demo_request", [...types].join());
  } finally {
    smtp.close();
    await db.delete(tenants).where(eq(tenants.slug, slug));
  }

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
