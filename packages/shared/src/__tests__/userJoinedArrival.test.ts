import { describe, expect, it } from "vitest";
import type { UserJoinedPayload } from "../types.js";
import { userJoinedPayloadSchema } from "../validation.js";

// AC-L26a with R-2: user:joined says whether the person took a new seat. The field is optional,
// so a broadcast from an older instance still parses, and a missing value counts as false.

const joined = {
  userId: "user-2",
  displayName: "Blair",
  role: "peer",
  mode: "collaboration",
  reconnectToken: "",
  yjsToken: "",
  stateVersion: 2,
  isImportEnabled: true,
};

describe("userJoinedPayloadSchema isArrival (AC-L26a)", () => {
  it.each([true, false])("accepts isArrival %s and keeps it", (isArrival) => {
    const parsed = userJoinedPayloadSchema.safeParse({ ...joined, isArrival });

    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ isArrival });
  });

  it("accepts a payload without isArrival and treats it as no arrival", () => {
    const parsed = userJoinedPayloadSchema.safeParse(joined);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.isArrival === true).toBe(false);
    // The field is known to the schema, so a present value is kept rather than stripped.
    expect(userJoinedPayloadSchema.safeParse({ ...joined, isArrival: true }).data?.isArrival).toBe(
      true,
    );
  });

  it.each([
    ["text", "true"],
    ["a number", 1],
    ["null", null],
    ["an object", { value: true }],
  ])("rejects isArrival sent as %s", (_label, isArrival) => {
    expect(userJoinedPayloadSchema.safeParse({ ...joined, isArrival }).success).toBe(false);
  });

  it("lets the shared payload type carry isArrival", () => {
    const payload: UserJoinedPayload = {
      ...joined,
      role: "peer",
      mode: "collaboration",
      isArrival: true,
    };

    expect(userJoinedPayloadSchema.parse(payload)).toMatchObject({ isArrival: true });
  });
});
