import { brand } from "../brand";
import { estimatedPayment } from "../money";
import type { Engagement } from "../types";

/**
 * Adult and juvenile rates for an engagement. Reads the snapshot stored at
 * intake (or later admin/proposal change). Older records without a juvenile
 * snapshot fall back to the brand juvenile rate.
 */
export function engagementRates(engagement: Engagement) {
  return {
    adultRate: engagement.intake.perGtRate || brand.defaultPerGtRate,
    juvenileRate: engagement.intake.juvenileRate || brand.juvenileRate,
  };
}

export function engagementPricing(engagement: Engagement) {
  const rates = engagementRates(engagement);
  const reservedCapacity = engagement.intake.tortoiseCount;
  return {
    ...rates,
    reservedCapacity,
    estimatedTotal: estimatedPayment(reservedCapacity, rates.adultRate),
  };
}
