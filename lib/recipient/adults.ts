import type { TortoiseSex } from "./types";

/**
 * FWC adult mapping used for Adults Actually Relocated and the summary
 * adult count. Male, Female, and SubAdult count as adults. Juvenile and
 * Unknown do not. Keep this mapping in this one file.
 */
export const ADULT_SEXES: readonly TortoiseSex[] = ["Male", "Female", "SubAdult"];

export function isAdultSex(sex: string): boolean {
  return (ADULT_SEXES as readonly string[]).includes(sex);
}

export function countAdultsRelocated(rows: Array<{ sex: string; deletedAt?: string | null }>) {
  return rows.filter((row) => !row.deletedAt && isAdultSex(row.sex)).length;
}

export function countJuvenilesRelocated(rows: Array<{ sex: string; deletedAt?: string | null }>) {
  return rows.filter((row) => !row.deletedAt && row.sex === "Juvenile").length;
}
