import { ROOM_CODE } from "@codeshare/shared";

const TOTAL_LENGTH = ROOM_CODE.SEGMENT_LENGTH * ROOM_CODE.SEGMENT_COUNT;

export function stripRoomCodeInput(raw: string): string {
  return raw
    .toLowerCase()
    .split("")
    .filter((ch) => ROOM_CODE.ALPHABET.includes(ch))
    .slice(0, TOTAL_LENGTH)
    .join("");
}

/** Match the room path, never substrings of a host, query or fragment. */
export function extractRoomCode(raw: string): string {
  const trimmed = raw.trim();
  if (!/[/:.?#]/.test(trimmed)) return stripRoomCodeInput(trimmed);
  const path = URL.parse(trimmed, "https://example.invalid")?.pathname ?? "";
  const match = /\/room\/([a-z2-7]{3}-?[a-z2-7]{3})(?=\/|$)/i.exec(path);
  return stripRoomCodeInput(match?.[1] ?? "");
}

export function formatRoomCode(stripped: string): string {
  if (stripped.length <= ROOM_CODE.SEGMENT_LENGTH) return stripped;
  return `${stripped.slice(0, ROOM_CODE.SEGMENT_LENGTH)}-${stripped.slice(ROOM_CODE.SEGMENT_LENGTH)}`;
}

export function isRoomCodeComplete(stripped: string): boolean {
  return stripped.length === TOTAL_LENGTH;
}

export function normalizeRoomCodeInput(raw: string): string | null {
  const stripped = stripRoomCodeInput(raw);
  if (!isRoomCodeComplete(stripped)) return null;
  return formatRoomCode(stripped);
}
