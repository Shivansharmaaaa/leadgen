import { and, asc, eq } from "drizzle-orm";
import { db, messages } from "@/server/db";
import { crisisFollowUp } from "./guardrails";

/**
 * The reply while talk of suicide is still open in this conversation, or null.
 * Reads everything they have said: with the last few messages only, it ended
 * by itself after about five turns. Null on the message that starts it, which
 * Gate 1 answers.
 */
export async function openCrisis(conversationId: string, country?: string): Promise<string | null> {
  const said = await db.query.messages.findMany({
    columns: { body: true },
    where: and(eq(messages.conversationId, conversationId), eq(messages.direction, "inbound")),
    orderBy: asc(messages.createdAt),
  });
  return crisisFollowUp(said.map((m) => m.body), country);
}
