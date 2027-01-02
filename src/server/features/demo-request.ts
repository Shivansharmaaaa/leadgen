import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, events, tenants } from "@/server/db";
import { emailAdapter, emailConfigured } from "@/server/channels/email";

/**
 * Demo requests from the public website: business owners asking Leadgen for a
 * demo, not a tenant's customers.
 *
 * They are kept as events under a tenant of their own, created on first use.
 * Not under the business the owner app manages: `npm run seed` deletes and
 * recreates that one, and its team has no business reading our prospects.
 * Nothing here contacts the person who asked; a human does that.
 */

const EVENT = "demo_request";
export const TRADES = [
  "Heating and cooling (HVAC)", "Plumbing", "Electrical", "Other home services",
  "Salon, spa or fitness", "Dental or medical", "Vet or pet care", "Garage or car services",
  "Legal, money or immigration", "Teaching or childcare", "Restaurant, events or hotel", "Property", "Shop or online shop", "Other",
] as const;

/** The underscore keeps it out of reach of the public chat API, which only accepts [a-z0-9-] slugs. */
const operatorSlug = () => process.env.OPERATOR_TENANT_SLUG ?? "_leadgen";

/** Postgres jsonb refuses NUL; the other control characters are only ever noise. */
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
const text = (max: number) => z.string().transform(clean).pipe(z.string().max(max, `Keep this under ${max} characters.`));
const line = (max: number) => text(max).transform((s) => s.replace(/\s+/g, " "));
const required = (max: number, message: string) =>
  z.string({ required_error: message, invalid_type_error: message }).pipe(line(max)).pipe(z.string().min(1, message));

const EMAIL = "Enter an email address we can reply to, like name@example.com.";

export const demoRequestSchema = z.object({
  name: required(100, "Enter your name."),
  business: required(120, "Enter your business name."),
  trade: z.enum(TRADES, { errorMap: () => ({ message: "Choose your kind of business." }) }),
  city: required(100, "Enter the city or town you work in."),
  email: required(254, EMAIL).pipe(z.string().email(EMAIL)),
  phone: line(40).refine((s) => !s || (s.match(/\d/g) ?? []).length >= 7, "That phone number looks too short. Check it, or leave it blank.").default(""),
  message: text(2000).default(""),
});

export type DemoRequest = z.infer<typeof demoRequestSchema>;
export type StoredDemoRequest = DemoRequest & { id: string; at: Date };

const findOperator = () => db.query.tenants.findFirst({ where: eq(tenants.slug, operatorSlug()) });

export async function saveDemoRequest(request: DemoRequest): Promise<string> {
  let operator = await findOperator();
  if (!operator) {
    await db.insert(tenants).values({ name: "Leadgen", slug: operatorSlug() }).onConflictDoNothing();
    operator = await findOperator();
  }
  const [row] = await db.insert(events).values({ tenantId: operator!.id, type: EVENT, payload: request }).returning();
  return row.id;
}

/** Newest first, for the owner app. Every field is whatever a stranger typed: render it as text. */
export async function listDemoRequests(limit = 100): Promise<StoredDemoRequest[]> {
  const operator = await findOperator();
  if (!operator) return [];
  const rows = await db.query.events.findMany({
    where: and(eq(events.tenantId, operator.id), eq(events.type, EVENT)),
    orderBy: desc(events.createdAt),
    limit,
  });
  return rows.map((r) => ({ ...(r.payload as DemoRequest), id: r.id, at: r.createdAt }));
}

/** Tell ourselves, never the person who asked. Call it after the request is saved. */
export async function notifyDemoRequest(request: DemoRequest): Promise<{ sent: boolean; reason?: string }> {
  if (!emailConfigured()) return { sent: false, reason: "email not configured" };
  const operator = await findOperator();
  if (!operator) return { sent: false, reason: "no operator tenant" };
  const result = await emailAdapter.send({
    tenantId: operator.id,
    conversationId: randomUUID(), // no thread to reply under
    channel: "email",
    to: { channel: "email", externalId: process.env.DEMO_REQUEST_EMAIL || process.env.EMAIL_FROM! },
    body: Object.entries(request).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n"),
    meta: { subject: `Demo request: ${request.business}` },
  });
  return { sent: result.status === "sent", reason: result.error };
}
