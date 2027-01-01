"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/server/auth/owner";
import { createDemo, deleteDemo, renewLink, revokeLink, type DemoInput } from "@/server/features/demo-kit";

export async function makeDemo(input: DemoInput) {
  await requireOwner();
  const r = await createDemo(input);
  if (r.ok) revalidatePath("/demos");
  return r;
}

export async function newLink(id: string) {
  await requireOwner();
  const link = await renewLink(id);
  revalidatePath("/demos");
  return link;
}

export async function turnOff(id: string): Promise<void> {
  await requireOwner();
  await revokeLink(id);
  revalidatePath("/demos");
}

export async function removeDemo(id: string): Promise<void> {
  await requireOwner();
  await deleteDemo(id);
  revalidatePath("/demos");
}
