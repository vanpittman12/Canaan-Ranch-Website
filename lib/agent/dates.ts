import { addOneYear, businessDateOnly } from "../money";

export function isRealCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function assertDeliveryDate(
  deliveryDate: string,
  options: { now?: Date; expiration: string | null; expirationOverride: boolean },
) {
  if (!isRealCalendarDate(deliveryDate)) {
    throw new Error("Enter a valid delivery date.");
  }
  const today = businessDateOnly((options.now ?? new Date()).toISOString());
  if (deliveryDate > today) {
    throw new Error("Delivery date cannot be in the future.");
  }
  if (options.expiration && deliveryDate > options.expiration && !options.expirationOverride) {
    throw new Error("Delivery date is after the agreement expiration. Ask Canaan Preserve to override.");
  }
}

export function engagementExpiration(effectiveDate: string | null) {
  return effectiveDate ? addOneYear(effectiveDate) : null;
}

export function formatEastern(iso: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso)) + " ET";
}

export function formatMountain(iso: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso)) + " MT";
}
