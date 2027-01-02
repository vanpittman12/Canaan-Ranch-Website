"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { requireAgent } from "@/app/actions/agent";
import { recipientRecordsEnabled } from "@/lib/feature-flags";
import {
  MAX_UPLOAD_BYTES,
  parseTabularText,
  parseXlsxBytes,
  recheckPreviewRows,
  type ImportPreviewRow,
} from "@/lib/recipient/import";
import {
  RecipientError,
  deleteTortoiseRow,
  recordEndowmentDeposit,
  saveProjectSummary,
  saveRecipientSettings,
  saveTortoiseRow,
  saveTortoiseRows,
  saveTransferRecord,
} from "@/lib/recipient/service";
import type { RecipientActor } from "@/lib/recipient/types";
import { ADMIN_COOKIE, verifyAdminSession } from "@/lib/auth";
import { AGENT_COOKIE, readAgentSession } from "@/lib/agent/service";

export type RecipientActionState = {
  error?: string;
  message?: string;
  preview?: ImportPreviewRow[];
};

function requireFlag() {
  if (!recipientRecordsEnabled()) {
    notFound();
  }
}

async function adminActor(): Promise<RecipientActor> {
  await requireAdmin();
  requireFlag();
  return { kind: "admin", label: "Canaan Preserve" };
}

async function firmActor(): Promise<RecipientActor> {
  const session = await requireAgent();
  requireFlag();
  return { kind: "firm", label: session.name, email: session.email };
}

async function actorFromSession(): Promise<RecipientActor> {
  requireFlag();
  const jar = await cookies();
  if (await verifyAdminSession(jar.get(ADMIN_COOKIE)?.value)) {
    return { kind: "admin", label: "Canaan Preserve" };
  }
  const session = await readAgentSession(jar.get(AGENT_COOKIE)?.value);
  if (session) {
    return { kind: "firm", label: session.name, email: session.email };
  }
  redirect("/agent");
}

function fail(error: unknown, fallback: string): RecipientActionState {
  if (error instanceof Error && (error.message.startsWith("redirect:") || error.message === "notFound")) {
    throw error;
  }
  if (error instanceof RecipientError) {
    return { error: error.message };
  }
  return { error: error instanceof Error ? error.message : fallback };
}

function draftFromForm(formData: FormData) {
  return {
    dateReceived: String(formData.get("dateReceived") ?? ""),
    tortoiseId: String(formData.get("tortoiseId") ?? ""),
    sex: String(formData.get("sex") ?? ""),
    sizeMm: String(formData.get("sizeMm") ?? ""),
    weightG: String(formData.get("weightG") ?? ""),
    health: String(formData.get("health") ?? ""),
    releaseDate: String(formData.get("releaseDate") ?? ""),
    markingType: String(formData.get("markingType") ?? ""),
    markedBy: String(formData.get("markedBy") ?? ""),
    releasedBy: String(formData.get("releasedBy") ?? ""),
    onMap: String(formData.get("onMap") ?? ""),
    onTable: String(formData.get("onTable") ?? ""),
  };
}

function revalidatePermit(permitId: string) {
  revalidatePath("/admin/recipient");
  revalidatePath(`/admin/recipient/permits/${permitId}`);
  revalidatePath("/admin/recipient/endowment");
  revalidatePath("/agent/recipient");
  revalidatePath(`/agent/permits/${permitId}`);
}

export async function saveAdminTortoise(
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await adminActor();
    const id = String(formData.get("id") ?? "") || undefined;
    await saveTortoiseRow({ actor, permitId, id, draft: draftFromForm(formData) });
    revalidatePermit(permitId);
    return { message: "Saved the tortoise row." };
  } catch (error) {
    return fail(error, "Unable to save the tortoise row.");
  }
}

export async function saveFirmTortoise(
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await firmActor();
    const id = String(formData.get("id") ?? "") || undefined;
    await saveTortoiseRow({ actor, permitId, id, draft: draftFromForm(formData) });
    revalidatePermit(permitId);
    return { message: "Saved the tortoise row." };
  } catch (error) {
    return fail(error, "Unable to save the tortoise row.");
  }
}

export async function deleteAdminTortoise(permitId: string, formData: FormData) {
  const actor = await adminActor();
  await deleteTortoiseRow({ actor, permitId, id: String(formData.get("id") ?? "") });
  revalidatePermit(permitId);
}

export async function deleteFirmTortoise(permitId: string, formData: FormData) {
  const actor = await firmActor();
  await deleteTortoiseRow({ actor, permitId, id: String(formData.get("id") ?? "") });
  revalidatePermit(permitId);
}

export async function previewAdminImport(
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    await adminActor();
    return { preview: await previewFromForm(formData) };
  } catch (error) {
    return fail(error, "Unable to read those rows.");
  }
}

export async function previewFirmImport(
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    await firmActor();
    await actorPermitCheck(permitId);
    return { preview: await previewFromForm(formData) };
  } catch (error) {
    return fail(error, "Unable to read those rows.");
  }
}

async function actorPermitCheck(permitId: string) {
  const actor = await firmActor();
  const { requireRecipientPermitAccess } = await import("@/lib/recipient/service");
  await requireRecipientPermitAccess(actor, permitId);
}

async function previewFromForm(formData: FormData) {
  const file = formData.get("file");
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new RecipientError("Choose a file that is 2 MB or smaller.");
    }
    const name = file.name.toLowerCase();
    if (name.endsWith(".csv") || file.type === "text/csv") {
      return parseTabularText(await file.text());
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return parseXlsxBytes(bytes);
    } catch (error) {
      throw new RecipientError(error instanceof Error ? error.message : "This file is not a readable spreadsheet.");
    }
  }
  try {
    return parseTabularText(String(formData.get("paste") ?? ""));
  } catch (error) {
    throw new RecipientError(error instanceof Error ? error.message : "Unable to read those rows.");
  }
}

function previewFromSavedJson(raw: string) {
  let parsed: ImportPreviewRow[];
  try {
    parsed = JSON.parse(raw) as ImportPreviewRow[];
  } catch {
    throw new RecipientError("The preview could not be read. Preview the rows again.");
  }
  try {
    return recheckPreviewRows(parsed);
  } catch (error) {
    throw new RecipientError(error instanceof Error ? error.message : "The preview could not be read. Preview the rows again.");
  }
}

export async function saveAdminImport(
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await adminActor();
    const preview = previewFromSavedJson(String(formData.get("preview") ?? "[]"));
    await saveTortoiseRows({ actor, permitId, rows: preview });
    revalidatePermit(permitId);
    return { message: `Saved ${preview.length} tortoise row${preview.length === 1 ? "" : "s"}.` };
  } catch (error) {
    return fail(error, "Unable to save those rows.");
  }
}

export async function saveFirmImport(
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await firmActor();
    const preview = previewFromSavedJson(String(formData.get("preview") ?? "[]"));
    await saveTortoiseRows({ actor, permitId, rows: preview });
    revalidatePermit(permitId);
    return { message: `Saved ${preview.length} tortoise row${preview.length === 1 ? "" : "s"}.` };
  } catch (error) {
    return fail(error, "Unable to save those rows.");
  }
}

export async function saveAdminTransfer(
  transferId: string,
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await adminActor();
    await saveTransferRecord({ actor, transferId, ...transferFields(formData) });
    revalidatePermit(permitId);
    return { message: "Saved the transfer record." };
  } catch (error) {
    return fail(error, "Unable to save the transfer record.");
  }
}

export async function saveFirmTransfer(
  transferId: string,
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await firmActor();
    await saveTransferRecord({ actor, transferId, ...transferFields(formData) });
    revalidatePermit(permitId);
    return { message: "Saved the transfer record." };
  } catch (error) {
    return fail(error, "Unable to save the transfer record.");
  }
}

function transferFields(formData: FormData) {
  return {
    projectName: String(formData.get("projectName") ?? ""),
    permitNo: String(formData.get("permitNo") ?? ""),
    numberPermitted: String(formData.get("numberPermitted") ?? ""),
    consultant: String(formData.get("consultant") ?? ""),
    transferDate: String(formData.get("transferDate") ?? ""),
    permitteeName: String(formData.get("permitteeName") ?? ""),
    signatureName: String(formData.get("signatureName") ?? ""),
    signatureDate: String(formData.get("signatureDate") ?? ""),
    noTransferred: String(formData.get("noTransferred") ?? ""),
    noAccepted: String(formData.get("noAccepted") ?? ""),
    healthNotes: String(formData.get("healthNotes") ?? ""),
  };
}

export async function saveAdminSummary(
  permitId: string,
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await adminActor();
    await saveProjectSummary({
      actor,
      permitId,
      closed: formData.get("closed") === "on",
      adults: String(formData.get("adults") ?? ""),
      juveniles: String(formData.get("juveniles") ?? ""),
      hatchlings: String(formData.get("hatchlings") ?? ""),
      nests: String(formData.get("nests") ?? ""),
      finalInvoiceSent: formData.get("finalInvoiceSent") === "on",
      consultant: String(formData.get("consultant") ?? ""),
      project: String(formData.get("project") ?? ""),
      permittee: String(formData.get("permittee") ?? ""),
      county: String(formData.get("county") ?? ""),
      permitted: String(formData.get("permitted") ?? ""),
      expirationDate: String(formData.get("expirationDate") ?? ""),
    });
    revalidatePermit(permitId);
    return { message: "Saved the project summary." };
  } catch (error) {
    return fail(error, "Unable to save the project summary.");
  }
}

export async function saveAdminRecipientSettings(
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await adminActor();
    await saveRecipientSettings({
      rate: String(formData.get("rate") ?? ""),
      overdueDays: String(formData.get("overdueDays") ?? ""),
      actor: actor.label,
    });
    revalidatePath("/admin/recipient/endowment");
    return { message: "Saved the endowment settings." };
  } catch (error) {
    return fail(error, "Unable to save the settings.");
  }
}

export async function saveAdminDeposit(
  _prev: RecipientActionState,
  formData: FormData,
): Promise<RecipientActionState> {
  try {
    const actor = await adminActor();
    const permitIds = formData.getAll("permitId").map(String);
    const amounts = formData.getAll("allocation").map(String);
    await recordEndowmentDeposit({
      actor,
      depositDate: String(formData.get("depositDate") ?? ""),
      amount: String(formData.get("amount") ?? ""),
      reference: String(formData.get("reference") ?? ""),
      note: String(formData.get("note") ?? ""),
      allocations: permitIds.map((permitId, index) => ({ permitId, amount: amounts[index] ?? "" })),
    });
    revalidatePath("/admin/recipient/endowment");
    revalidatePath("/admin/recipient");
    return { message: "Recorded the trust deposit." };
  } catch (error) {
    return fail(error, "Unable to record the deposit.");
  }
}

export async function recipientActorForDownload() {
  return actorFromSession();
}
