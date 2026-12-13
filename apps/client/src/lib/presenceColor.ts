import { userJoinSchema } from "@codeshare/shared";

/**
 * Fixed palette for remote cursors (AC-F1). Each entry names a CSS color token
 * in index.css. The class with the same id (the token without `--color-`)
 * sets `--presence-color` for cursor, selection and label styles.
 */
export const PRESENCE_COLORS = [
  "--color-presence-1",
  "--color-presence-2",
  "--color-presence-3",
  "--color-presence-4",
  "--color-presence-5",
  "--color-presence-6",
  "--color-presence-7",
  "--color-presence-8",
] as const;

export type PresenceColor = (typeof PRESENCE_COLORS)[number];

/** Picks a palette color from a hash (FNV-1a over code points) of the name. */
export function presenceColor(name: string): PresenceColor {
  let hash = 0x811c9dc5;
  for (const char of name) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  const index = (hash >>> 0) % PRESENCE_COLORS.length;
  return PRESENCE_COLORS[index] ?? PRESENCE_COLORS[0];
}

export function isPresenceColor(value: unknown): value is PresenceColor {
  return typeof value === "string" && (PRESENCE_COLORS as readonly string[]).includes(value);
}

/** Class name for a palette color, e.g. `presence-3`. */
export function presenceClass(color: PresenceColor): string {
  return color.replace(/^--color-/, "");
}

const displayNameSchema = userJoinSchema.shape.displayName;

/** Returns the trimmed name when it follows the display name rules, else null. */
export function parseDisplayName(value: unknown): string | null {
  const result = displayNameSchema.safeParse(value);
  return result.success ? result.data : null;
}
