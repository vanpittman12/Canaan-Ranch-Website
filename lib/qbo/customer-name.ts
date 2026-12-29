/** QBO DisplayName: max 500, no colon/tab/newline. */
export function sanitizeCustomerDisplayName(raw: string, uniqueSuffix: string) {
  const cleaned = raw.replace(/[:\t\n\r]/g, " ").replace(/\s+/g, " ").trim() || "Buyer";
  if (cleaned.length <= 500) {
    return cleaned;
  }
  const suffix = ` ${uniqueSuffix}`.slice(0, 40);
  return `${cleaned.slice(0, 500 - suffix.length).trim()}${suffix}`;
}

export function escapeQboQueryValue(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
