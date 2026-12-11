import { describe, expect, it } from "vitest";
import type { DeadlineKey } from "../deadline.js";
import {
  deadlinesKey,
  decodeDeadlineMember,
  encodeDeadlineMember,
  roomDeadlinesKey,
} from "../deadlineMember.js";

const KEY: DeadlineKey = { kind: "grace_expiry", roomCode: "abc-xyz", subject: "user-1" };

describe("deadline member encoding", () => {
  it("round-trips a key", () => {
    const member = encodeDeadlineMember(KEY);

    expect(decodeDeadlineMember(member)).toEqual({ ok: true, key: KEY });
  });

  it("gives the same member for the same key", () => {
    expect(encodeDeadlineMember({ ...KEY })).toBe(encodeDeadlineMember(KEY));
    expect(encodeDeadlineMember({ ...KEY, subject: "user-2" })).not.toBe(encodeDeadlineMember(KEY));
  });

  it.each([
    ["not JSON", "grace_expiry:abc-xyz:user-1", "invalid_json"],
    ["a JSON object", JSON.stringify(KEY), "invalid_shape"],
    ["a short tuple", JSON.stringify(["grace_expiry", "abc-xyz"]), "invalid_shape"],
    ["an unknown kind", JSON.stringify(["lunch", "abc-xyz", "user-1"]), "invalid_shape"],
    ["an invalid room code", JSON.stringify(["grace_expiry", "abc", "user-1"]), "invalid_shape"],
    ["an empty subject", JSON.stringify(["grace_expiry", "abc-xyz", ""]), "invalid_shape"],
    ["an uppercase room code", JSON.stringify(["grace_expiry", "ABC-XYZ", "u1"]), "not_canonical"],
    ["extra spaces", '["grace_expiry", "abc-xyz", "user-1"]', "not_canonical"],
  ])("rejects %s", (_label, member, reason) => {
    expect(decodeDeadlineMember(member)).toEqual({ ok: false, reason });
  });

  it("builds keys under the prefix", () => {
    expect(deadlinesKey("p:")).toBe("p:deadlines");
    expect(roomDeadlinesKey("p:", "abc-xyz")).toBe("p:deadlines:room:abc-xyz");
  });
});
