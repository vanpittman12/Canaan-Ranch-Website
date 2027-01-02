import { brand } from "../brand";
import { estimatedPayment } from "../money";
import type { Engagement } from "../types";

/**
 * Adult and juvenile rates for an engagement. A later change will store both
 * rates on the engagement; callers should keep using this helper.
 */
export function engagementRates(engagement: Engagement) {
  return {
    adultRate: engagement.intake.perGtRate || brand.defaultPerGtRate,
    juvenileRate: brand.juvenileRate,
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
