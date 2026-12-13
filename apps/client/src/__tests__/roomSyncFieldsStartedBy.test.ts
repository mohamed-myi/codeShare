import { describe, expect, it } from "vitest";
import { SYNC_FIELDS } from "../reducers/roomSyncFields.ts";

describe("room sync fields", () => {
  it("orders who started the run with the rest of the room state", () => {
    expect(SYNC_FIELDS).toContain("executionStartedBy");
  });
});
