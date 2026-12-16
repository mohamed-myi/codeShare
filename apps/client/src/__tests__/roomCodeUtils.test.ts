import { expect, it } from "vitest";
import { extractRoomCode } from "../lib/roomCodeUtils.ts";

it.each([
  "https://room/abc-xyz",
  "//room/abc-xyz",
  "https://codeshare.example.com/?next=/room/abc-xyz",
  "example.org/#/room/abc-xyz",
])("does not take a room path from a host, query or fragment (%s)", (raw) => {
  expect(extractRoomCode(raw)).toBe("");
});
