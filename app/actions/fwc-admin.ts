"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import type { AdminPortalState } from "@/app/actions/qbo-admin";
import { assignPermit } from "@/lib/agent/service";
import { fwcMatchEnabled } from "@/lib/feature-flags";
import {
  changePermitNumber,
  chooseAmendmentVersion,
  confirmFwcPermit,
  refreshFwcAlertsForPermit,
  requestFwcRecheck,
} from "@/lib/fwc/service";

function requireFwc() {
  if (!fwcMatchEnabled()) {
    notFound();
  }
}

export async function confirmFwcPermitMatch(
  permitId: string,
  engagementId: string,
  _prev: AdminPortalState,
  _formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  requireFwc();
  try {
    await confirmFwcPermit(permitId);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to confirm the permit." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  return { message: "Saved. This is marked as the right permit." };
}

export async function requestFwcPermitCheck(
  permitId: string,
  engagementId: string,
  _prev: AdminPortalState,
  _formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  requireFwc();
  try {
    await requestFwcRecheck(permitId);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to request another check." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  return { message: "This permit will be checked on the next lookup." };
}

export async function saveFwcPermitNumber(
  permitId: string,
  engagementId: string,
  _prev: AdminPortalState,
  formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  requireFwc();
  try {
    await changePermitNumber(permitId, String(formData.get("permitNumber") ?? ""));
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save the permit number." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  return {
    message:
      "Permit number saved. Existing deliveries and invoices keep the old permit number. It will be checked again.",
  };
}

export async function chooseFwcAmendment(
  permitId: string,
  engagementId: string,
  permitNumber: string,
  _prev: AdminPortalState,
  _formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  requireFwc();
  try {
    await chooseAmendmentVersion(permitId, permitNumber);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save that permit version." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  return {
    message:
      "Permit version saved. Existing deliveries and invoices keep the old permit number. It will be checked again.",
  };
}

export async function assignSuggestedFwcAgent(
  permitId: string,
  engagementId: string,
  agentId: string,
  _prev: AdminPortalState,
  _formData: FormData,
): Promise<AdminPortalState> {
  await requireAdmin();
  requireFwc();
  try {
    await assignPermit(permitId, agentId);
    await refreshFwcAlertsForPermit(permitId);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to assign the agent." };
  }
  revalidatePath(`/admin/engagements/${engagementId}`);
  return { message: "Agent assigned." };
}
