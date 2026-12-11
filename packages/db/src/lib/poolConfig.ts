export const DEFAULT_POOL_MAX = 10;

const POSITIVE_INTEGER = /^[1-9]\d*$/;

export type PoolMaxResult = { ok: true; value: number } | { ok: false; reason: string };

/** Parse PG_POOL_MAX. Missing or empty uses the default. */
export function parsePoolMax(raw: string | undefined): PoolMaxResult {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") {
    return { ok: true, value: DEFAULT_POOL_MAX };
  }
  const value = Number(trimmed);
  if (!POSITIVE_INTEGER.test(trimmed) || !Number.isSafeInteger(value)) {
    return { ok: false, reason: "pg_pool_max_not_positive_integer" };
  }
  return { ok: true, value };
}
