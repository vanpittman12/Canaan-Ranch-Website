import { brand } from "../brand";
import { getEngagement, listEngagements, updateEngagement } from "../store";
import type { Engagement } from "../types";
import { termsAreLocked, termsLockMessage } from "./lock";
import { loadDefaultRates } from "./settings";
import { getAdminSettingsStore } from "./settings-store";

export function snapshotRatesFromEngagement(engagement: Engagement) {
  return {
    adultRate: engagement.intake.perGtRate || brand.defaultPerGtRate,
    juvenileRate: engagement.intake.juvenileRate || brand.juvenileRate,
  };
}

async function writeSnapshotRow(
  engagementId: string,
  rates: { adultRate: number; juvenileRate: number },
  source: string,
) {
  const store = await getAdminSettingsStore();
  await store.saveRateSnapshot({
    engagementId,
    adultRate: rates.adultRate,
    juvenileRate: rates.juvenileRate,
    snapshottedAt: new Date().toISOString(),
    source,
  });
}

export async function persistRateSnapshot(
  engagement: Engagement,
  source: string,
  rates?: { adultRate: number; juvenileRate: number },
) {
  const fillMissingOnly = source === "backfill" || (source === "intake" && !rates);
  const saved = await updateEngagement(engagement.id, (current) => {
    if (source !== "intake" && source !== "backfill" && termsAreLocked(current)) {
      throw new Error(termsLockMessage(current));
    }
    if (fillMissingOnly) {
      return {
        ...current,
        intake: {
          ...current.intake,
          perGtRate: current.intake.perGtRate || rates?.adultRate || brand.defaultPerGtRate,
          juvenileRate: current.intake.juvenileRate || rates?.juvenileRate || brand.juvenileRate,
        },
      };
    }
    const nextRates = rates ?? snapshotRatesFromEngagement(current);
    return {
      ...current,
      intake: {
        ...current.intake,
        perGtRate: nextRates.adultRate,
        juvenileRate: nextRates.juvenileRate,
      },
    };
  });
  const stored = snapshotRatesFromEngagement(saved);
  await writeSnapshotRow(saved.id, stored, source);
  return stored;
}

/** Stamp current default rates onto a newly created engagement. */
export async function snapshotRatesAtIntake(engagement: Engagement) {
  const defaults = await loadDefaultRates();
  const adultRate = engagement.intake.perGtRate || defaults.adultRate;
  const juvenileRate = engagement.intake.juvenileRate || defaults.juvenileRate;
  return persistRateSnapshot(engagement, "intake", { adultRate, juvenileRate });
}

/**
 * Existing engagements keep the rates they already had. Backfill only fills
 * missing adult or juvenile fields on the freshly re-read record.
 */
export async function backfillEngagementRateSnapshots() {
  const engagements = await listEngagements();
  const store = await getAdminSettingsStore();
  for (const engagement of engagements) {
    const fresh = (await getEngagement(engagement.id)) ?? engagement;
    if (termsAreLocked(fresh)) {
      const existing = await store.getRateSnapshot(fresh.id);
      if (!existing) {
        await writeSnapshotRow(fresh.id, snapshotRatesFromEngagement(fresh), "backfill");
      }
      continue;
    }
    const existing = await store.getRateSnapshot(fresh.id);
    if (existing && fresh.intake.juvenileRate && fresh.intake.perGtRate) {
      continue;
    }
    await persistRateSnapshot(fresh, "backfill");
  }
}

export async function applyEngagementRates(
  engagementId: string,
  rates: { adultRate: number; juvenileRate: number },
  source: string,
) {
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    throw new Error("Engagement not found.");
  }
  if (termsAreLocked(engagement)) {
    throw new Error(termsLockMessage(engagement));
  }
  await persistRateSnapshot(engagement, source, rates);
  return getEngagement(engagementId);
}
