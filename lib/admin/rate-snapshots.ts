import { brand } from "../brand";
import { getEngagement, listEngagements, updateEngagement } from "../store";
import type { Engagement } from "../types";
import { AMENDMENT_NEEDED, termsAreLocked } from "./lock";
import { loadDefaultRates } from "./settings";
import { getAdminSettingsStore } from "./settings-store";

export function snapshotRatesFromEngagement(engagement: Engagement) {
  return {
    adultRate: engagement.intake.perGtRate || brand.defaultPerGtRate,
    juvenileRate: engagement.intake.juvenileRate || brand.juvenileRate,
  };
}

export async function persistRateSnapshot(
  engagement: Engagement,
  source: string,
  rates?: { adultRate: number; juvenileRate: number },
) {
  const nextRates = rates ?? snapshotRatesFromEngagement(engagement);
  const store = await getAdminSettingsStore();
  await store.saveRateSnapshot({
    engagementId: engagement.id,
    adultRate: nextRates.adultRate,
    juvenileRate: nextRates.juvenileRate,
    snapshottedAt: new Date().toISOString(),
    source,
  });
  const juvenileMissing = !engagement.intake.juvenileRate;
  const adultMissing = !engagement.intake.perGtRate;
  if (juvenileMissing || adultMissing || rates) {
    await updateEngagement(engagement.id, (current) => {
      if (source !== "intake" && source !== "backfill" && termsAreLocked(current)) {
        throw new Error(AMENDMENT_NEEDED);
      }
      return {
        ...current,
        intake: {
          ...current.intake,
          perGtRate: nextRates.adultRate,
          juvenileRate: nextRates.juvenileRate,
        },
      };
    });
  }
  return nextRates;
}

/** Stamp current default rates onto a newly created engagement. */
export async function snapshotRatesAtIntake(engagement: Engagement) {
  const defaults = await loadDefaultRates();
  const adultRate = engagement.intake.perGtRate || defaults.adultRate;
  const juvenileRate = engagement.intake.juvenileRate || defaults.juvenileRate;
  return persistRateSnapshot(engagement, "intake", { adultRate, juvenileRate });
}

/**
 * Existing engagements keep the rates they already had. Adult comes from the
 * stored per-GT rate (or the brand default). Juvenile comes from the stored
 * juvenile rate, otherwise the brand default of $3,000.
 */
export async function backfillEngagementRateSnapshots() {
  const engagements = await listEngagements();
  const store = await getAdminSettingsStore();
  for (const engagement of engagements) {
    const fresh = (await getEngagement(engagement.id)) ?? engagement;
    const existing = await store.getRateSnapshot(fresh.id);
    if (existing) {
      if (!fresh.intake.juvenileRate || !fresh.intake.perGtRate) {
        await updateEngagement(fresh.id, (current) => ({
          ...current,
          intake: {
            ...current.intake,
            perGtRate: current.intake.perGtRate || existing.adultRate,
            juvenileRate: current.intake.juvenileRate || existing.juvenileRate,
          },
        }));
      }
      continue;
    }
    await persistRateSnapshot(fresh, "backfill", snapshotRatesFromEngagement(fresh));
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
    throw new Error(AMENDMENT_NEEDED);
  }
  await persistRateSnapshot(engagement, source, rates);
  return getEngagement(engagementId);
}
