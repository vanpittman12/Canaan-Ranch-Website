import { brand } from "../brand";
import { addOneYear } from "../money";
import type { DeliveryRecord } from "../agent/types";
import type { Engagement } from "../types";

/** Van's permitted site total until a later settings page makes it editable. */
export const DEFAULT_TOTAL_CAPACITY = brand.defaultTotalCapacity;

/** Single read path so a later settings value can replace the default. */
export function siteCapacityTotal() {
  return DEFAULT_TOTAL_CAPACITY;
}

/** Reserved only when reservation_letter_issues.issued_at is set. */
export function letterIssued(engagementId: string, issuedIds: Iterable<string>) {
  return new Set(issuedIds).has(engagementId);
}

export function deliveredCount(
  deliveries: Array<Pick<DeliveryRecord, "adults" | "juveniles" | "status">>,
) {
  return deliveries
    .filter((row) => row.status !== "voided")
    .reduce((sum, row) => sum + row.adults + row.juveniles, 0);
}

function liveDeliveries(deliveries: DeliveryRecord[]) {
  return deliveries.filter((row) => row.status !== "voided");
}

/**
 * Per engagement, used = max(reserved if the letter is issued, delivered).
 * Remaining = total − sum(used). Over-delivery on a reserved engagement still
 * uses the extra tortoises. Going over capacity is informational only.
 */
export function capacityTotals(input: {
  engagements: Engagement[];
  deliveries: DeliveryRecord[];
  issuedIds: Iterable<string>;
  totalCapacity?: number;
  cancelledIds?: Iterable<string>;
}) {
  const issued = new Set(input.issuedIds);
  const cancelled = new Set(input.cancelledIds ?? []);
  const live = liveDeliveries(input.deliveries);
  const reservedEngagements = input.engagements.filter(
    (row) => issued.has(row.id) && !cancelled.has(row.id),
  );
  const reserved = reservedEngagements.reduce((sum, row) => sum + row.intake.tortoiseCount, 0);
  const delivered = deliveredCount(live);
  const engagementIds = new Set([
    ...input.engagements.map((row) => row.id),
    ...live.map((row) => row.engagementId),
  ]);
  let used = 0;
  for (const id of engagementIds) {
    const engagement = input.engagements.find((row) => row.id === id);
    const reservedHere =
      engagement && issued.has(id) && !cancelled.has(id) ? engagement.intake.tortoiseCount : 0;
    const deliveredHere = deliveredCount(live.filter((row) => row.engagementId === id));
    used += Math.max(reservedHere, deliveredHere);
  }
  const total = input.totalCapacity ?? siteCapacityTotal();
  const remaining = total - used;
  return {
    openReservations: reservedEngagements.filter((row) => row.status !== "declined").length,
    reserved,
    delivered,
    remaining,
    totalCapacity: total,
    overCapacity: remaining < 0,
    remainingNote: remaining < 0
      ? "Over capacity. This is informational only and does not block work."
      : null,
  };
}

export function engagementExpirationDate(engagement: Pick<Engagement, "effectiveDate">) {
  return engagement.effectiveDate ? addOneYear(engagement.effectiveDate) : null;
}
