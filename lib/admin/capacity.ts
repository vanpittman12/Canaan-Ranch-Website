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
 * Remaining = total − reserved (letter issued) − delivered, without counting a
 * delivered tortoise twice. Delivered tortoises already sit inside the reserved
 * count once the letter is issued, so remaining subtracts reserved plus any
 * delivered tortoises that are not already inside that reserved count.
 * Going over capacity is informational only.
 */
export function capacityTotals(input: {
  engagements: Engagement[];
  deliveries: DeliveryRecord[];
  issuedIds: Iterable<string>;
  totalCapacity?: number;
}) {
  const issued = new Set(input.issuedIds);
  const reservedEngagements = input.engagements.filter((row) => issued.has(row.id));
  const reservedIds = new Set(reservedEngagements.map((row) => row.id));
  const reserved = reservedEngagements.reduce((sum, row) => sum + row.intake.tortoiseCount, 0);
  const live = liveDeliveries(input.deliveries);
  const delivered = deliveredCount(live);
  const deliveredOutsideReserved = deliveredCount(
    live.filter((row) => !reservedIds.has(row.engagementId)),
  );
  const total = input.totalCapacity ?? siteCapacityTotal();
  const remaining = total - reserved - deliveredOutsideReserved;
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
