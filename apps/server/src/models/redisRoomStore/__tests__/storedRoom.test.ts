import { describe, expect, it } from "vitest";
import { ROOM_SCHEMA_VERSION } from "../../roomSerialization.js";
import { decodeRoomReply } from "../storedRoom.js";

const CODE = "abc-def";
const NEWER = String(ROOM_SCHEMA_VERSION + 1);

describe("decodeRoomReply", () => {
  it.each([
    { label: "no data", reply: ["hash", "3", NEWER, null] },
    { label: "no version", reply: ["hash", null, NEWER, "<v2>"] },
    { label: "a version this release can't read", reply: ["hash", "v3", NEWER, "<v2>"] },
  ])("reads a newer schema with $label as too new, so it is never deleted", ({ reply }) => {
    expect(decodeRoomReply(CODE, reply)).toEqual({
      kind: "too_new",
      schemaVersion: ROOM_SCHEMA_VERSION + 1,
    });
  });

  it("still reads a missing field as damage for the current schema", () => {
    expect(decodeRoomReply(CODE, ["hash", null, String(ROOM_SCHEMA_VERSION), "{}"])).toMatchObject({
      kind: "damaged",
      reason: "missing_field",
    });
  });
});
