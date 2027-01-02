"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { requireAdmin } from "@/app/actions/admin";
import { adminSessionIdFromToken, ADMIN_COOKIE } from "@/lib/auth";
import { cancelOrCloseEngagement, unhideEngagement } from "@/lib/admin/lifecycle";
import { editEngagementDetails } from "@/lib/admin/edit-engagement";
import { decideRateProposal } from "@/lib/admin/proposals";
import {
  saveCapacitySetting,
  saveDefaultRateSettings,
  saveNotificationEmailSetting,
} from "@/lib/admin/settings";
import { revokeAdminSession, revokeOtherAdminSessions } from "@/lib/admin/sessions";
import { adminOversightEnabled, recipientRecordsEnabled } from "@/lib/feature-flags";
import { getAgentStore } from "@/lib/agent/store";
import { qboSetupEnabled } from "@/lib/feature-flags";

export type SettingsActionState = {
  error?: string;
  message?: string;
};

function requireOversight() {
  if (!adminOversightEnabled()) {
    notFound();
  }
}

export async function saveCapacityAction(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  await requireAdmin();
  requireOversight();
  try {
    await saveCapacitySetting(Number(formData.get("totalCapacity")));
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save capacity." };
  }
  revalidatePath("/admin/settings");
  revalidatePath("/admin");
  return { message: "Total capacity saved. Going over this number is a warning only." };
}

export async function saveDefaultRatesAction(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  await requireAdmin();
  requireOversight();
  try {
    await saveDefaultRateSettings({
      adultRate: Number(formData.get("adultRate")),
      juvenileRate: Number(formData.get("juvenileRate")),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save default rates." };
  }
  revalidatePath("/admin/settings");
  return { message: "Default rates saved. Existing engagements keep the rates they already have." };
}

export async function saveEndowmentSettingsAction(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  await requireAdmin();
  requireOversight();
  if (!recipientRecordsEnabled()) {
    notFound();
  }
  try {
    const { saveRecipientSettings } = await import("@/lib/recipient/service");
    await saveRecipientSettings({
      rate: String(formData.get("rate") ?? ""),
      overdueDays: String(formData.get("overdueDays") ?? ""),
      actor: "Van",
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save the endowment rate." };
  }
  revalidatePath("/admin/settings");
  revalidatePath("/admin/recipient/endowment");
  return {
    message:
      "Endowment rate saved. Tortoises already received keep the rate that was in effect when they arrived.",
  };
}

export async function saveNotificationEmailsAction(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  await requireAdmin();
  requireOversight();
  try {
    await saveNotificationEmailSetting(String(formData.get("emails") ?? ""));
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save notification emails." };
  }
  revalidatePath("/admin/settings");
  return { message: "Notification emails saved." };
}

export async function editEngagementAction(
  engagementId: string,
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  await requireAdmin();
  requireOversight();
  const permitNumbers: Array<{ id: string; permitNumber: string }> = [];
  if (qboSetupEnabled()) {
    const permits = await (await getAgentStore()).listPermits(engagementId);
    for (const permit of permits) {
      const next = formData.get(`permit-${permit.id}`);
      if (typeof next === "string") {
        permitNumbers.push({ id: permit.id, permitNumber: next });
      }
    }
  }
  try {
    await editEngagementDetails(engagementId, {
      buyerLegalName: String(formData.get("buyerLegalName") ?? ""),
      buyerAttention: String(formData.get("buyerAttention") ?? ""),
      buyerTitle: String(formData.get("buyerTitle") ?? ""),
      buyerEmail: String(formData.get("buyerEmail") ?? ""),
      buyerStreet: String(formData.get("buyerStreet") ?? ""),
      buyerCity: String(formData.get("buyerCity") ?? ""),
      buyerState: String(formData.get("buyerState") ?? ""),
      buyerPostalCode: String(formData.get("buyerPostalCode") ?? ""),
      buyerPhone: String(formData.get("buyerPhone") ?? ""),
      tortoiseCount: Number(formData.get("tortoiseCount")),
      relocationCounty: String(formData.get("relocationCounty") ?? ""),
      authorizedAgentName: String(formData.get("authorizedAgentName") ?? ""),
      authorizedAgentCompany: String(formData.get("authorizedAgentCompany") ?? ""),
      donorCompanyAffiliation: String(formData.get("donorCompanyAffiliation") ?? ""),
      donorSiteName: String(formData.get("donorSiteName") ?? ""),
      donorSiteDescription: String(formData.get("donorSiteDescription") ?? ""),
      buyerWitnessName: String(formData.get("buyerWitnessName") ?? ""),
      buyerWitnessEmail: String(formData.get("buyerWitnessEmail") ?? ""),
      adultRate: Number(formData.get("adultRate")),
      juvenileRate: Number(formData.get("juvenileRate")),
      permitNumbers,
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save these changes." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  revalidatePath(`/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function cancelEngagementAction(
  engagementId: string,
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  await requireAdmin();
  requireOversight();
  try {
    await cancelOrCloseEngagement({
      engagementId,
      kind: "cancelled",
      reason: String(formData.get("reason") ?? ""),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to cancel this engagement." };
  }
  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function closeEngagementAction(
  engagementId: string,
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  await requireAdmin();
  requireOversight();
  try {
    await cancelOrCloseEngagement({
      engagementId,
      kind: "closed",
      reason: String(formData.get("reason") ?? ""),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to close this engagement." };
  }
  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function unhideEngagementAction(
  engagementId: string,
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  void formData;
  await requireAdmin();
  requireOversight();
  try {
    await unhideEngagement(engagementId);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to unhide this engagement." };
  }
  revalidatePath("/admin");
  revalidatePath(`/admin/engagements/${engagementId}`);
  redirect(`/admin/engagements/${engagementId}`);
}

export async function decideRateProposalAction(
  proposalId: string,
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  await requireAdmin();
  requireOversight();
  const decision = String(formData.get("decision") ?? "");
  if (decision !== "approved" && decision !== "rejected") {
    return { error: "Choose approve or reject." };
  }
  try {
    const decided = await decideRateProposal({
      proposalId,
      decision,
      reason: String(formData.get("reason") ?? ""),
    });
    revalidatePath(`/admin/engagements/${decided.engagementId}`);
    revalidatePath("/admin");
    redirect(`/admin/engagements/${decided.engagementId}`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("redirect:")) {
      throw error;
    }
    return { error: error instanceof Error ? error.message : "Unable to record that decision." };
  }
}

export async function signOutAdminSessionAction(sessionId: string) {
  await requireAdmin();
  requireOversight();
  const jar = await cookies();
  const current = adminSessionIdFromToken(jar.get(ADMIN_COOKIE)?.value);
  await revokeAdminSession(sessionId);
  revalidatePath("/admin/sessions");
  if (current === sessionId) {
    jar.delete(ADMIN_COOKIE);
    redirect("/admin/login");
  }
}

export async function signOutOtherAdminSessionsAction() {
  await requireAdmin();
  requireOversight();
  const jar = await cookies();
  const current = adminSessionIdFromToken(jar.get(ADMIN_COOKIE)?.value);
  if (!current) {
    return;
  }
  await revokeOtherAdminSessions(current);
  revalidatePath("/admin/sessions");
}
