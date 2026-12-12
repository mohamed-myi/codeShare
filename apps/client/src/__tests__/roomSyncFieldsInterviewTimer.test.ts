import { describe, expect, it } from "vitest";
import { SYNC_FIELDS } from "../reducers/roomSyncFields.ts";

describe("room sync fields", () => {
  it.each([
    "interviewStartedAt",
    "interviewEndedAt",
    "interviewTargetMinutes",
    "interviewElapsedMs",
  ])("orders the interview timer's %s with the rest of the room state", (field) => {
    expect(SYNC_FIELDS).toContain(field);
  });
});
