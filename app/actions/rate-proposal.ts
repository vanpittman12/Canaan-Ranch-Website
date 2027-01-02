"use server";

import { revalidatePath } from "next/cache";
import { requireAgent } from "@/app/actions/agent";
import { proposeFirmRates } from "@/lib/admin/proposals";
import { adminOversightEnabled, firmsEnabled } from "@/lib/feature-flags";
import { notFound } from "next/navigation";

export type RateProposalState = {
  error?: string;
  message?: string;
};

export async function proposeEngagementRates(
  engagementId: string,
  _prev: RateProposalState,
  formData: FormData,
): Promise<RateProposalState> {
  if (!adminOversightEnabled() || !firmsEnabled()) {
    notFound();
  }
  const session = await requireAgent();
  try {
    await proposeFirmRates({
      email: session.email,
      engagementId,
      adultRate: formData.get("adultRate"),
      juvenileRate: formData.get("juvenileRate"),
      note: String(formData.get("note") ?? ""),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to send that proposal." };
  }
  revalidatePath(`/agent/engagements/${engagementId}`);
  return { message: "Proposal sent. It applies only after Van approves it." };
}
