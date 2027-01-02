import { NextRequest, NextResponse } from "next/server";
import { desc, eq, and } from "drizzle-orm";
import { db, conversations, messages, contacts, staff, events } from "@/server/db";
import { getAdapter } from "@/server/channels/registry";
import { deliver } from "@/server/core/ingest";
import type { Channel } from "@/server/core/types";
import { screenOutbound } from "@/server/core/guardrails";
import { recordOutreachOutcome } from "@/server/learning/incrementality";
import { enough, getViewer, roleIn } from "@/server/auth/viewer";
import { claimHeldFollowUp } from "@/server/features/quotes";
import { eraseContact } from "@/server/features/erasure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Human takeover.
 *
 * Three actions a person needs before they will trust this with their
 * customers: take the thread off the AI, send their own reply, and approve or
 * edit a draft the guardrails held. Without these the inbox is a read-only
 * window and the product is unusable in anger.
 */
type Action =
  | { action: "takeover"; conversationId: string }
  | { action: "release"; conversationId: string }
  | { action: "reply"; conversationId: string; body: string }
  | { action: "approve_draft"; messageId: string; body?: string }
  | { action: "discard_draft"; messageId: string }
  | { action: "erase_contact"; contactId: string };

export async function POST(req: Request) {
  // The middleware only looks at the cookie; this is where a person's account
  // is checked, and that the record they named is in a business of theirs.
  const jar = new NextRequest(req.url, { headers: req.headers }).cookies;
  const viewer = await getViewer((name) => jar.get(name)?.value);
  if (!viewer) return NextResponse.json({ error: "sign in required" }, { status: 401 });
  let payload: Action;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  if (!payload || !ACTIONS.has(payload.action)) return NextResponse.json({ error: "unknown action" }, { status: 400 });

  // The same answer for a record that isn't there and one that isn't theirs.
  const tenantId = await businessOf(payload);
  const needed = payload.action === "erase_contact" ? "owner" : "staff";
  if (!tenantId || !enough(await roleIn(viewer, tenantId), needed)) {
    return NextResponse.json({ error: "Not found, or not yours to change." }, { status: 404 });
  }

  switch (payload.action) {
    case "takeover":
      return setPaused(payload.conversationId, true);
    case "release":
      return setPaused(payload.conversationId, false);
    case "reply":
      return sendReply(payload.conversationId, payload.body);
    case "approve_draft":
      return approveDraft(payload.messageId, payload.body);
    case "discard_draft":
      return discardDraft(payload.messageId);
    case "erase_contact": {
      // Scoped to the tenant that owns the contact; the report says what went.
      const contact = await db.query.contacts.findFirst({ where: eq(contacts.id, payload.contactId) });
      if (!contact) return NextResponse.json({ error: "no such contact" }, { status: 404 });
      return NextResponse.json(await eraseContact(contact.tenantId, contact.id, `${viewer.label} via inbox`));
    }
    default:
      return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }
}

const ACTIONS = new Set<string>(["takeover", "release", "reply", "approve_draft", "discard_draft", "erase_contact"] satisfies Action["action"][]);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Whose record this action will touch. Chosen by the action, not by which ids
 * were sent: a request naming a thread of theirs beside somebody else's
 * message must be judged on the one that is used.
 */
async function businessOf(p: Action): Promise<string | null> {
  const find = async (id: unknown, get: (id: string) => Promise<{ tenantId: string } | undefined>) =>
    typeof id === "string" && UUID.test(id) ? (await get(id))?.tenantId ?? null : null;
  switch (p.action) {
    case "takeover": case "release": case "reply":
      return find(p.conversationId, (id) => db.query.conversations.findFirst({ where: eq(conversations.id, id) }));
    case "approve_draft": case "discard_draft":
      return find(p.messageId, (id) => db.query.messages.findFirst({ where: eq(messages.id, id) }));
    case "erase_contact":
      return find(p.contactId, (id) => db.query.contacts.findFirst({ where: eq(contacts.id, id) }));
    default:
      return null;
  }
}

async function setPaused(conversationId: string, paused: boolean) {
  const convo = await db.query.conversations.findFirst({
    where: eq(conversations.id, conversationId),
  });
  if (!convo) return NextResponse.json({ error: "conversation not found" }, { status: 404 });

  await db.update(conversations)
    .set({ aiPaused: paused })
    .where(eq(conversations.id, conversationId));

  await db.insert(events).values({
    tenantId: convo.tenantId,
    type: paused ? "human_took_over" : "returned_to_ai",
    conversationId,
    contactId: convo.contactId,
    payload: {},
  });

  return NextResponse.json({ ok: true, aiPaused: paused });
}

async function sendReply(conversationId: string, body: string) {
  if (!body?.trim()) return NextResponse.json({ error: "body is required" }, { status: 400 });

  const convo = await db.query.conversations.findFirst({
    where: eq(conversations.id, conversationId),
  });
  if (!convo) return NextResponse.json({ error: "conversation not found" }, { status: 404 });

  const contact = await db.query.contacts.findFirst({
    where: eq(contacts.id, convo.contactId),
  });
  const member = await db.query.staff.findFirst({ where: eq(staff.tenantId, convo.tenantId) });

  const stop = contact ? await optedOut(contact, conversationId) : null;
  if (stop) return NextResponse.json({ error: stop }, { status: 409 });

  const to = resolveAddress(convo.channel, contact);
  if (!to) return NextResponse.json({ error: "no address for this contact on this channel" }, { status: 400 });

  // Someone who only filled in a form has never written to us here, so this is us writing first.
  const initiated = await onlyAForm(conversationId), transactional = initiated && convo.channel === "email";
  const refused = initiated ? await refusedByChannel(convo.tenantId, conversationId, convo.channel, to, body.trim(), transactional) : null;
  if (refused) return NextResponse.json({ error: refused }, { status: 409 });

  // Taking over implicitly pauses the AI — two voices in one thread is worse
  // than either alone.
  if (!convo.aiPaused) {
    await db.update(conversations).set({ aiPaused: true }).where(eq(conversations.id, conversationId));
  }

  const sent = await deliver({
    tenantId: convo.tenantId,
    conversationId,
    channel: convo.channel,
    to: { channel: convo.channel, externalId: to },
    body: body.trim(),
    authorType: "human",
    authorStaffId: member?.id,
    initiated,
    transactional,
  });
  if (!sent) return NextResponse.json({ error: "It couldn't be sent. The conversation shows why." }, { status: 502 });

  return NextResponse.json({ ok: true, sent, aiPaused: true });
}

/**
 * Approve a held draft, optionally edited.
 *
 * An edited draft is re-screened: a human can legitimately quote a price the
 * AI may not, but they should not be able to send something that trips a
 * guardrail by accident. The verdict is returned either way rather than
 * silently blocking.
 */
async function approveDraft(messageId: string, editedBody?: string) {
  const draft = await db.query.messages.findFirst({ where: eq(messages.id, messageId) });
  if (!draft) return NextResponse.json({ error: "draft not found" }, { status: 404 });
  if (draft.status !== "held_for_review") {
    return NextResponse.json({ error: `message is ${draft.status}, not held` }, { status: 400 });
  }

  const convo = await db.query.conversations.findFirst({
    where: eq(conversations.id, draft.conversationId),
  });
  const contact = convo
    ? await db.query.contacts.findFirst({ where: eq(contacts.id, convo.contactId) })
    : null;
  if (!convo || !contact) return NextResponse.json({ error: "conversation missing" }, { status: 404 });

  const body = (editedBody ?? draft.body).trim();
  const to = resolveAddress(convo.channel, contact);
  if (!to) return NextResponse.json({ error: "no address for this contact" }, { status: 400 });

  // It may have waited here for days. Approving is sending, so a STOP since
  // then wins, and one held for want of consent still needs that consent. A
  // quote follow-up also stops for a reply or a decision, and claims itself.
  const held = String(draft.meta?.holdReason ?? "");
  const quote = Boolean(draft.meta?.quoteId);
  // The words are for drafts held before this was saved with them.
  const initiated = quote || draft.meta?.initiated === true || /\bconsent\b|do-not-contact/i.test(held);
  const transactional = draft.meta?.transactional === true;
  if (quote) {
    const go = await claimHeldFollowUp(draft);
    if (!go.ok) return NextResponse.json({ error: `Not sent: ${go.reason}.` }, { status: 409 });
  } else {
    const stop = await optedOut(contact, convo.id, draft.createdAt) ??
      (initiated ? await refusedByChannel(convo.tenantId, convo.id, convo.channel, to, body, transactional) : null);
    if (stop) return NextResponse.json({ error: stop }, { status: 409 });

    // Claimed first, so a double click sends one.
    const claimed = await db.update(messages).set({ status: "queued" })
      .where(and(eq(messages.id, messageId), eq(messages.status, "held_for_review"))).returning({ id: messages.id });
    if (!claimed.length) return NextResponse.json({ error: "message was already sent" }, { status: 409 });
  }

  const sent = await deliver({
    tenantId: convo.tenantId,
    conversationId: convo.id,
    channel: convo.channel,
    to: { channel: convo.channel, externalId: to },
    body,
    authorType: "human",
    initiated,
    transactional,
    meta: typeof draft.meta?.subject === "string" ? { subject: draft.meta.subject } : undefined,
  });
  if (!sent) {
    await db.update(messages).set({ status: "held_for_review" }).where(eq(messages.id, messageId));
    return NextResponse.json({ error: "It couldn't be sent, so the draft is still here." }, { status: 502 });
  }

  await db.update(messages)
    .set({ status: "sent", meta: { ...draft.meta, approvedByHuman: true, edited: Boolean(editedBody) } })
    .where(eq(messages.id, messageId));

  await db.insert(events).values({
    tenantId: convo.tenantId,
    type: "draft_approved",
    conversationId: convo.id,
    contactId: contact.id,
    payload: { edited: Boolean(editedBody), originalHold: draft.meta?.holdReason ?? null },
  });

  return NextResponse.json({ ok: true, sent });
}

async function discardDraft(messageId: string) {
  const draft = await db.query.messages.findFirst({ where: eq(messages.id, messageId) });
  if (!draft) return NextResponse.json({ error: "draft not found" }, { status: 404 });

  await db.update(messages)
    .set({ status: "failed", error: "discarded by human reviewer" })
    .where(eq(messages.id, messageId));

  await db.insert(events).values({
    tenantId: draft.tenantId,
    type: "draft_discarded",
    conversationId: draft.conversationId,
    payload: { holdReason: draft.meta?.holdReason ?? null },
  });

  return NextResponse.json({ ok: true });
}

/**
 * Why a person may not write to this customer: they said STOP. Answering
 * something they wrote after that is fine; a draft from before it never is.
 */
async function optedOut(contact: typeof contacts.$inferSelect, conversationId: string, draftedAt?: Date): Promise<string | null> {
  if (!contact.doNotContact) return null;
  const why = "They asked not to be contacted, so nothing was sent.";
  const stopped = await db.query.events.findFirst({
    where: and(eq(events.contactId, contact.id), eq(events.type, "opt_out")), orderBy: desc(events.createdAt),
  });
  const last = await db.query.messages.findFirst({
    where: and(eq(messages.conversationId, conversationId), eq(messages.direction, "inbound")), orderBy: desc(messages.createdAt),
  });
  if (!stopped || !last) return why;
  // Timed by the STOP message, not its event: messages use this server's clock and events the
  // database's, and a few milliseconds between them made a later message look older.
  const id = stopped.payload.messageId;
  const said = typeof id === "string" ? await db.query.messages.findFirst({ where: and(eq(messages.id, id), eq(messages.tenantId, contact.tenantId)) }) : undefined;
  const at = said?.createdAt ?? stopped.createdAt;
  if (draftedAt && draftedAt <= at) return why;
  // The STOP is itself a message from them.
  return last.id !== id && last.createdAt > at ? null : why;
}

/** True when all they "said" in this thread is a web form's contents. */
async function onlyAForm(conversationId: string): Promise<boolean> {
  const said = await db.query.messages.findMany({
    columns: { meta: true }, where: and(eq(messages.conversationId, conversationId), eq(messages.direction, "inbound")),
  });
  return said.length > 0 && said.every((m) => m.meta?.businessInitiated === true);
}

/** The channel's own consent rule, asked before sending so a refusal doesn't add a second held draft. */
async function refusedByChannel(tenantId: string, conversationId: string, channel: Channel, to: string, body: string, transactional: boolean): Promise<string | null> {
  const gate = await getAdapter(channel)?.canSend?.({
    tenantId, conversationId, channel, to: { channel, externalId: to }, body, meta: { initiated: true, transactional },
  });
  return gate && !gate.ok ? `Not sent: ${gate.reason}.` : null;
}

function resolveAddress(
  channel: string,
  contact: { primaryPhone: string | null; primaryEmail: string | null } | null | undefined,
): string | null {
  if (!contact) return null;
  if (channel === "sms" || channel === "voice" || channel === "whatsapp") return contact.primaryPhone;
  if (channel === "email") return contact.primaryEmail;
  // Social threads are addressed by the platform identity, resolved at send time.
  return contact.primaryPhone ?? contact.primaryEmail ?? "unknown";
}
