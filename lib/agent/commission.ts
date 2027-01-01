/**
 * Firm commission setup. Rates only. This file does not compute owed or
 * pending payout amounts.
 */

export class CommissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommissionError";
  }
}

const RATE_ERROR = "Enter a commission from 0 to 100, with up to two decimal places.";

export const DEFAULT_FIRM_COMMISSION_PERCENT = "7.00";

/** Blank stays unset for an engagement override. Otherwise 0–100 with at most two decimal places. */
export function parseCommissionPercent(raw: unknown): string | null {
  if (raw == null) {
    return null;
  }
  const text = String(raw).trim();
  if (!text) {
    return null;
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new CommissionError(RATE_ERROR);
  }
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new CommissionError(RATE_ERROR);
  }
  const [whole, fraction] = text.split(".");
  const normalizedWhole = String(Number(whole));
  if (!fraction) {
    return normalizedWhole;
  }
  return `${normalizedWhole}.${fraction}`;
}

export function commissionPercentNumber(stored: string | null | undefined): number | null {
  if (stored == null || stored === "") {
    return null;
  }
  const value = Number(stored);
  return Number.isFinite(value) ? value : null;
}

/** Firm rates start at 7.00. Blank on a firm save keeps that default. */
export function parseFirmCommissionPercent(raw: unknown): string {
  const parsed = parseCommissionPercent(raw);
  return parsed ?? DEFAULT_FIRM_COMMISSION_PERCENT;
}

/**
 * Override on the engagement wins. Otherwise the firm's rate. Otherwise null,
 * meaning the rate is not set.
 */
export function effectiveCommissionRate(input: {
  overridePercent: string | null | undefined;
  firmPercent: string | null | undefined;
}): number | null {
  const override = commissionPercentNumber(input.overridePercent ?? null);
  if (override != null) {
    return override;
  }
  return commissionPercentNumber(input.firmPercent ?? null);
}

export function parsePayoutAmountCents(raw: unknown): number {
  const text = String(raw ?? "")
    .trim()
    .replace(/[$,]/g, "");
  if (!text) {
    throw new CommissionError("Enter the amount paid.");
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new CommissionError("Enter the amount paid in dollars and cents.");
  }
  const [whole, fraction = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isInteger(cents) || cents <= 0) {
    throw new CommissionError("Enter an amount greater than zero.");
  }
  return cents;
}

export function parseInvoiceIds(raw: unknown): string[] {
  const ids = String(raw ?? "")
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (ids.length === 0) {
    throw new CommissionError("Enter at least one invoice id this payout covers.");
  }
  return [...new Set(ids)];
}
