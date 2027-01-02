import { getAgentStore } from "../agent/store";
import { qboSetupEnabled } from "../feature-flags";
import { getEngagement, updateEngagement } from "../store";
import { parseTortoiseRate } from "./rate-limits";
import type { IntakeFields } from "../types";
import { recordAdminEvent } from "./events";
import { termsAreLocked, termsLockMessage } from "./lock";
import { persistRateSnapshot } from "./rate-snapshots";
import { adminOversightEnabled } from "../feature-flags";
import { brand } from "../brand";

export type EngagementEditInput = {
  buyerLegalName: string;
  buyerAttention: string;
  buyerTitle: string;
  buyerEmail: string;
  buyerStreet: string;
  buyerCity: string;
  buyerState: string;
  buyerPostalCode: string;
  buyerPhone: string;
  tortoiseCount: number;
  relocationCounty: string;
  authorizedAgentName: string;
  authorizedAgentCompany: string;
  donorCompanyAffiliation: string;
  donorSiteName: string;
  donorSiteDescription: string;
  buyerWitnessName: string;
  buyerWitnessEmail: string;
  adultRate?: number;
  juvenileRate?: number;
  permitNumbers?: Array<{ id: string; permitNumber: string }>;
};

function required(value: string, label: string) {
  const trimmed = value.trim();
  if (trimmed.length < 2) {
    throw new Error(`${label} is required.`);
  }
  return trimmed;
}

export async function editEngagementDetails(
  engagementId: string,
  input: EngagementEditInput,
  actor = "Van",
) {
  if (!adminOversightEnabled()) {
    throw new Error("Admin oversight is off.");
  }
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    throw new Error("Engagement not found.");
  }
  if (termsAreLocked(engagement)) {
    throw new Error(termsLockMessage(engagement));
  }
  if (!Number.isInteger(input.tortoiseCount) || input.tortoiseCount < 1) {
    throw new Error("Reserved count must be a whole number of 1 or more.");
  }

  const nextIntake: IntakeFields = {
    ...engagement.intake,
    buyerLegalName: required(input.buyerLegalName, "Buyer legal name"),
    buyerAttention: required(input.buyerAttention, "Contact name"),
    buyerTitle: required(input.buyerTitle, "Title"),
    buyerEmail: required(input.buyerEmail, "Email"),
    buyerStreet: required(input.buyerStreet, "Street address"),
    buyerCity: required(input.buyerCity, "City"),
    buyerState: required(input.buyerState, "State"),
    buyerPostalCode: required(input.buyerPostalCode, "Postal code"),
    buyerPhone: required(input.buyerPhone, "Phone"),
    tortoiseCount: input.tortoiseCount,
    relocationCounty: required(input.relocationCounty, "County"),
    authorizedAgentName: required(input.authorizedAgentName, "Authorized agent name"),
    authorizedAgentCompany: required(input.authorizedAgentCompany, "Authorized agent company"),
    donorCompanyAffiliation: required(input.donorCompanyAffiliation, "Company affiliation"),
    donorSiteName: required(input.donorSiteName, "Project name"),
    donorSiteDescription: input.donorSiteDescription.trim(),
    buyerWitnessName: required(input.buyerWitnessName, "Buyer witness name"),
    buyerWitnessEmail: required(input.buyerWitnessEmail, "Buyer witness email"),
  };

  const changes: string[] = [];
  for (const key of Object.keys(nextIntake) as Array<keyof IntakeFields>) {
    if (String(engagement.intake[key] ?? "") !== String(nextIntake[key] ?? "")) {
      changes.push(`${String(key)}: ${String(engagement.intake[key] ?? "")} → ${String(nextIntake[key] ?? "")}`);
    }
  }

  let adultRate = engagement.intake.perGtRate;
  let juvenileRate = engagement.intake.juvenileRate;
  if (input.adultRate != null) {
    parseTortoiseRate(input.adultRate, "adult rate");
    if (input.adultRate !== adultRate) {
      changes.push(`adult rate: ${adultRate} → ${input.adultRate}`);
    }
    adultRate = input.adultRate;
  }
  if (input.juvenileRate != null) {
    parseTortoiseRate(input.juvenileRate, "juvenile rate");
    if (input.juvenileRate !== (juvenileRate || 0)) {
      changes.push(`juvenile rate: ${juvenileRate ?? "unset"} → ${input.juvenileRate}`);
    }
    juvenileRate = input.juvenileRate;
  }

  const saved = await updateEngagement(engagementId, (current) => {
    if (termsAreLocked(current)) {
      throw new Error(termsLockMessage(engagement));
    }
    return {
      ...current,
      intake: {
        ...current.intake,
        ...nextIntake,
        perGtRate: adultRate,
        juvenileRate,
      },
    };
  });
  await persistRateSnapshot(saved, "admin-edit", {
    adultRate,
    juvenileRate: juvenileRate || saved.intake.juvenileRate || brand.juvenileRate,
  });

  if (input.permitNumbers && qboSetupEnabled()) {
    const store = await getAgentStore();
    for (const permit of input.permitNumbers) {
      const current = await store.getPermit(permit.id);
      if (!current || current.engagementId !== engagementId) {
        throw new Error("Permit not found on this engagement.");
      }
      const nextNumber = permit.permitNumber.trim();
      if (!nextNumber) {
        throw new Error("Permit number cannot be blank.");
      }
      if (nextNumber !== current.permitNumber) {
        await store.upsertPermit({ ...current, permitNumber: nextNumber });
        changes.push(`permit ${current.permitNumber} → ${nextNumber}`);
      }
    }
  }

  if (changes.length > 0) {
    await recordAdminEvent({
      engagementId,
      kind: "edit",
      summary: "Engagement details updated",
      actor,
      detail: changes.join("; "),
    });
  }
  return getEngagement(engagementId);
}
