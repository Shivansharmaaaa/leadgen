"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/server/auth/owner";
import { addVariant, approve, PARTS, retire, type Part } from "@/server/marketing/experiments";
import { LOST_REASONS } from "@/server/marketing/learn";
import { correctReply, keepAnswer, keepReply, stateOf } from "@/server/marketing/objections";
import { REASONS, type Reason } from "@/server/marketing/replies";
import { recordOutcome } from "@/server/marketing/store";

export type Said = { error?: string; saved?: string } | undefined;

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
/** -1 is nobody's: an id that isn't a whole number the database can hold finds nothing. */
const idOf = (form: FormData) => { const n = Number(text(form, "id")); return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : -1; };
const SOURCE = "owner via outreach";
const isReason = (r: string): r is Reason => Object.hasOwn(REASONS, r);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function done(saved: string): Said {
  revalidatePath("/admin/outreach");
  return { saved };
}

export async function pasteReply(_: Said, form: FormData): Promise<Said> {
  await requireOwner();
  const words = text(form, "text").slice(0, 20_000), id = text(form, "business");
  if (!UUID.test(id)) return { error: "Choose the business it came from." };
  if (!words) return { error: "Paste what they wrote." };
  const kept = await keepReply({ prospectId: id, text: words, subject: text(form, "subject").slice(0, 300) || undefined });
  if (!kept) return { error: "That business isn't in the list any more." };
  if (kept.decidedBy === "guess" && !kept.stop) return done("Saved. It isn't clear what they mean, so it waits below for you to read.");
  return done(`Saved as: ${REASONS[kept.reason as Reason].toLowerCase()}.${kept.stop ? " They won't be suggested again." : ""}`);
}

export async function sortReply(_: Said, form: FormData): Promise<Said> {
  await requireOwner();
  const reason = text(form, "reason"), day = text(form, "day");
  if (!isReason(reason) || reason === "other") return { error: "Choose what they mean." };
  const when = /^\d{4}-\d\d-\d\d$/.test(day) ? new Date(`${day}T09:00:00Z`) : undefined;
  if (day && (!when || Number.isNaN(when.getTime()) || when <= new Date())) return { error: "Choose a day that is still to come." };
  return (await correctReply(idOf(form), reason, when)) ? done("Saved.") : { error: "That reply isn't here any more." };
}

export async function saveAnswer(_: Said, form: FormData): Promise<Said> {
  await requireOwner();
  const answer = text(form, "answer");
  if (!answer) return { error: "Paste what you wrote back." };
  const prospect = await keepAnswer(idOf(form), answer);
  if (!prospect) return { error: "That reply isn't here any more." };
  if (!form.get("demo")) return done("Saved.");
  return (await recordOutcome(prospect, "demo", null, SOURCE)) ? done("Saved, with the demo.") : done("Saved. The demo was on record already.");
}

/** How the demo went. Only for one that has a demo on record, so an old page can't change a business that has moved on. */
export async function endDemo(_: Said, form: FormData): Promise<Said> {
  await requireOwner();
  const id = text(form, "id"), went = text(form, "went");
  if (went !== "won" && !Object.hasOwn(LOST_REASONS, went)) return { error: "Choose how it went." };
  if (!UUID.test(id) || (await stateOf(id)).status !== "demo") return { error: "There is no open demo for that business any more." };
  await recordOutcome(id, went === "won" ? "won" : "lost", went === "won" ? null : went, SOURCE);
  return done("Saved.");
}

export async function addWording(_: Said, form: FormData): Promise<Said> {
  await requireOwner();
  const part = text(form, "part");
  if (!Object.hasOwn(PARTS, part)) return { error: "Choose which part it replaces." };
  const added = await addVariant({ play: text(form, "approach"), part: part as Part, text: text(form, "text") });
  return "id" in added ? done("Added. Approve it to start using it.") : { error: added.problems.join(" ") };
}

export async function decideWording(_: Said, form: FormData): Promise<Said> {
  await requireOwner();
  if (text(form, "decision") !== "approve") return (await retire(idOf(form))) ? done("Taken out.") : { error: "That wording isn't here any more." };
  const wrong = await approve(idOf(form));
  return wrong.length ? { error: wrong.join(" ") } : done("Approved.");
}
