"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { firmsEnabled } from "@/lib/feature-flags";
import {
  FirmError,
  addFirm,
  addFirmUser,
  assignEngagementFirm,
  checkAndRetryLetterIssue,
  confirmSuggestedFirm,
  deactivateFirm,
  issueReservationLetter,
  moveFirmUser,
  reactivateFirm,
  recordCommissionPayout,
  setEngagementCommissionOverride,
  updateFirm,
} from "@/lib/agent/firms";
import { deactivateAgent, inviteAgent, reactivateAgent } from "@/lib/agent/service";
import { CommissionError } from "@/lib/agent/commission";

export type FirmAdminState = {
  error?: string;
  message?: string;
};

function requireFirms() {
  if (!firmsEnabled()) {
    notFound();
  }
}

function fail(error: unknown, fallback: string): FirmAdminState {
  if (error instanceof FirmError || error instanceof CommissionError) {
    return { error: error.message };
  }
  return { error: error instanceof Error ? error.message : fallback };
}

export async function addAdminFirm(_prev: FirmAdminState, formData: FormData): Promise<FirmAdminState> {
  await requireAdmin();
  requireFirms();
  try {
    await addFirm({
      name: String(formData.get("name") ?? ""),
      gtaNumbers: String(formData.get("gtaNumbers") ?? ""),
      commissionPercent: String(formData.get("commissionPercent") ?? ""),
    });
  } catch (error) {
    return fail(error, "Unable to add the firm.");
  }
  revalidatePath("/admin/firms");
  redirect("/admin/firms");
}

export async function updateAdminFirm(
  firmId: string,
  _prev: FirmAdminState,
  formData: FormData,
): Promise<FirmAdminState> {
  await requireAdmin();
  requireFirms();
  try {
    await updateFirm({
      firmId,
      name: String(formData.get("name") ?? ""),
      gtaNumbers: String(formData.get("gtaNumbers") ?? ""),
      commissionPercent: String(formData.get("commissionPercent") ?? ""),
    });
  } catch (error) {
    return fail(error, "Unable to save the firm.");
  }
  revalidatePath("/admin/firms");
  revalidatePath(`/admin/firms/${firmId}`);
  return { message: "Saved." };
}

export async function deactivateAdminFirm(firmId: string) {
  await requireAdmin();
  requireFirms();
  await deactivateFirm(firmId);
  revalidatePath("/admin/firms");
  revalidatePath(`/admin/firms/${firmId}`);
}

export async function reactivateAdminFirm(firmId: string) {
  await requireAdmin();
  requireFirms();
  await reactivateFirm(firmId);
  revalidatePath("/admin/firms");
  revalidatePath(`/admin/firms/${firmId}`);
}

export async function addAdminFirmUser(
  firmId: string,
  _prev: FirmAdminState,
  formData: FormData,
): Promise<FirmAdminState> {
  await requireAdmin();
  requireFirms();
  try {
    await addFirmUser({
      firmId,
      name: String(formData.get("name") ?? ""),
      email: String(formData.get("email") ?? ""),
    });
  } catch (error) {
    return fail(error, "Unable to add the user.");
  }
  revalidatePath(`/admin/firms/${firmId}`);
  redirect(`/admin/firms/${firmId}`);
}

export async function moveAdminFirmUser(
  userId: string,
  firmId: string,
  _prev: FirmAdminState,
  formData: FormData,
): Promise<FirmAdminState> {
  await requireAdmin();
  requireFirms();
  try {
    await moveFirmUser({ userId, firmId: String(formData.get("firmId") ?? "") });
  } catch (error) {
    return fail(error, "Unable to move the user.");
  }
  revalidatePath(`/admin/firms/${firmId}`);
  redirect("/admin/firms");
}

export async function deactivateAdminFirmUser(userId: string, firmId: string) {
  await requireAdmin();
  requireFirms();
  await deactivateAgent(userId);
  revalidatePath(`/admin/firms/${firmId}`);
}

export async function reactivateAdminFirmUser(userId: string, firmId: string) {
  await requireAdmin();
  requireFirms();
  await reactivateAgent(userId);
  revalidatePath(`/admin/firms/${firmId}`);
}

export async function inviteAdminFirmUser(userId: string, firmId: string) {
  await requireAdmin();
  requireFirms();
  await inviteAgent(userId);
  revalidatePath(`/admin/firms/${firmId}`);
}

export async function assignAdminEngagementFirm(
  engagementId: string,
  _prev: FirmAdminState,
  formData: FormData,
): Promise<FirmAdminState> {
  await requireAdmin();
  requireFirms();
  try {
    const firmId = String(formData.get("firmId") ?? "").trim();
    await assignEngagementFirm({ engagementId, firmId: firmId || null });
  } catch (error) {
    return fail(error, "Unable to assign the firm.");
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  return { message: "Assignment saved." };
}

export async function saveAdminEngagementCommission(
  engagementId: string,
  _prev: FirmAdminState,
  formData: FormData,
): Promise<FirmAdminState> {
  await requireAdmin();
  requireFirms();
  try {
    await setEngagementCommissionOverride({
      engagementId,
      commissionPercent: String(formData.get("commissionPercent") ?? ""),
    });
  } catch (error) {
    return fail(error, "Unable to save the commission override.");
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  return { message: "Commission override saved." };
}

export async function recordAdminCommissionPayout(
  firmId: string,
  _prev: FirmAdminState,
  formData: FormData,
): Promise<FirmAdminState> {
  await requireAdmin();
  requireFirms();
  try {
    await recordCommissionPayout({
      firmId,
      amount: String(formData.get("amount") ?? ""),
      paidDate: String(formData.get("paidDate") ?? ""),
      reference: String(formData.get("reference") ?? ""),
      note: String(formData.get("note") ?? ""),
      invoiceIds: formData.getAll("invoiceIds").map(String).filter(Boolean).join(",") || String(formData.get("invoiceIds") ?? ""),
    });
  } catch (error) {
    return fail(error, "Unable to record the payout.");
  }
  revalidatePath(`/admin/firms/${firmId}`);
  redirect(`/admin/firms/${firmId}`);
}

export async function confirmAdminSuggestedFirm(
  engagementId: string,
  _prev: FirmAdminState,
  formData: FormData,
): Promise<FirmAdminState> {
  await requireAdmin();
  requireFirms();
  try {
    await confirmSuggestedFirm(engagementId, String(formData.get("suggestedFirmId") ?? ""));
  } catch (error) {
    return fail(error, "Unable to confirm the suggested firm.");
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  revalidatePath("/admin/firms");
  return { message: "Firm assignment saved." };
}

export async function retryAdminStuckLetter(engagementId: string) {
  await requireAdmin();
  requireFirms();
  await checkAndRetryLetterIssue({ engagementId, actorLabel: "Canaan Preserve" });
  revalidatePath(`/admin/engagements/${engagementId}`);
}

export async function issueAdminReservationLetter(engagementId: string) {
  await requireAdmin();
  requireFirms();
  await issueReservationLetter({
    engagementId,
    actorKind: "admin",
    actorLabel: "Canaan Preserve",
  });
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}
