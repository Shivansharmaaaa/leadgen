"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/server/auth/owner";
import { freshSignal } from "@/server/marketing/signals";
import { httpUrl } from "@/server/marketing/sources";
import { addSignal, recordOutcome } from "@/server/marketing/store";

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function saveOutcome(form: FormData): Promise<void> {
  await requireOwner();
  const reason = text(form, "reason");
  await recordOutcome(text(form, "id"), reason ? "lost" : text(form, "kind"), reason || null, "owner via prospects", text(form, "play") || null);
  revalidatePath("/prospects");
}

export type SignalState = { error?: string; saved?: string } | undefined;

export async function saveSignal(_: SignalState, form: FormData): Promise<SignalState> {
  await requireOwner();
  const signal = freshSignal(text(form, "signal"), text(form, "date"), httpUrl(text(form, "url")), text(form, "note"));
  if (!signal) return { error: "Choose what you saw, a date that isn't in the future, and the web page that shows it." };
  if (!(await addSignal(text(form, "id"), signal))) return { error: "That business isn't in the list any more." };
  revalidatePath("/prospects");
  return { saved: "Saved." };
}
