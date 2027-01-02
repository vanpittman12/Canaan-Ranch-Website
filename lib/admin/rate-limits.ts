export const MAX_TORTOISE_RATE = 100_000;

export function parseTortoiseRate(value: unknown, label: string) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > MAX_TORTOISE_RATE) {
    throw new Error(`Enter a whole-dollar ${label} from 1 to ${MAX_TORTOISE_RATE.toLocaleString("en-US")}.`);
  }
  return n;
}
