"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { recordAdminEvent } from "@/lib/admin/events";
import { refreshPaymentSnapshots } from "@/lib/admin/payments";
import { getAdminStore } from "@/lib/admin/store";
import { ADMIN_NOTE_AUTHOR } from "@/lib/admin/types";
import { adminOversightEnabled } from "@/lib/feature-flags";
import { getEngagement } from "@/lib/store";

export type OversightActionState = { error?: string; message?: string };

function requireOversight() {
  if (!adminOversightEnabled()) {
    notFound();
  }
}

export async function addAdminNote(
  engagementId: string,
  _prev: OversightActionState,
  formData: FormData,
): Promise<OversightActionState> {
  await requireAdmin();
  requireOversight();
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return { error: "Engagement not found." };
  }
  const body = String(formData.get("note") ?? "").trim();
  if (!body) {
    return { error: "Write a note before saving." };
  }
  if (body.length > 4000) {
    return { error: "Keep the note under 4,000 characters." };
  }
  const store = await getAdminStore();
  await store.addNote({
    id: crypto.randomUUID(),
    engagementId,
    body,
    author: ADMIN_NOTE_AUTHOR,
    createdAt: new Date().toISOString(),
  });
  await recordAdminEvent({
    engagementId,
    kind: "note",
    summary: "Internal note added",
    actor: ADMIN_NOTE_AUTHOR,
  });
  revalidatePath(`/admin/engagements/${engagementId}`);
  return { message: "Note saved." };
}

export async function deleteAdminNote(
  engagementId: string,
  noteId: string,
  _prev: OversightActionState,
  _formData: FormData,
): Promise<OversightActionState> {
  await requireAdmin();
  requireOversight();
  const store = await getAdminStore();
  const deleted = await store.deleteNote(noteId, engagementId);
  if (!deleted) {
    return { error: "That note is already gone." };
  }
  await recordAdminEvent({
    engagementId,
    kind: "note",
    summary: "Internal note deleted",
    actor: ADMIN_NOTE_AUTHOR,
  });
  revalidatePath(`/admin/engagements/${engagementId}`);
  return { message: "Note deleted." };
}

export async function refreshPaymentsNow(
  _prev: OversightActionState,
  _formData: FormData,
): Promise<OversightActionState> {
  await requireAdmin();
  requireOversight();
  const result = await refreshPaymentSnapshots({ force: true });
  revalidatePath("/admin");
  revalidatePath("/admin/payments");
  if (result.error) {
    return { error: `Payments could not be refreshed. ${result.error}` };
  }
  return { message: `Refreshed ${result.refreshed} invoice${result.refreshed === 1 ? "" : "s"}.` };
}
