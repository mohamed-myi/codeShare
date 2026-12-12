/**
 * Rounds a value to the nearest integer and limits it to the 0 to 100 range.
 * NaN returns 0. The result is never negative zero.
 */
export function clampPercent(value: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round(value)));
}
