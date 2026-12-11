import { describe, expect, it } from "vitest";
import { createRoomStateOrder, LOAD_FIELDS, stateVersionOf } from "../providers/roomStateOrder.ts";
import { SYNC_FIELDS } from "../reducers/roomSyncFields.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

const CASE_A = { input: { n: 1 }, expectedOutput: 1 };
const CASE_B = { input: { n: 2 }, expectedOutput: 2 };

describe("room state order", () => {
  it("skips only the sync fields a newer event set, and all of them for an older sync", () => {
    const order = createRoomStateOrder();

    expect(order.acceptSync(syncAt(5)).skipped).toEqual([]);
    expect(order.recordChange({ stateVersion: 7 }, ["pendingHintRequest"])).toBe(false);

    expect(order.acceptSync(syncAt(6)).skipped).toEqual(["pendingHintRequest"]);
    expect(order.acceptSync(syncAt(5)).skipped).toEqual(SYNC_FIELDS);
    expect(order.acceptSync(syncAt(7)).skipped).toEqual([]);
  });

  it("marks an event stale when a field it sets holds a newer version", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(5));
    order.recordChange({ stateVersion: 7 }, ["hintsUsed"]);

    expect(order.recordChange({ stateVersion: 6 }, ["users"])).toBe(false);
    expect(order.recordChange({ stateVersion: 6 }, ["users", "hintsUsed"])).toBe(true);
    expect(order.recordChange({ stateVersion: 5 }, ["users"])).toBe(true);
  });

  it("applies an event at the version already applied, unless that version holds its change", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(5));

    expect(order.recordChange({ stateVersion: 5 }, ["users"])).toBe(false);
    expect(
      order.recordChange({ stateVersion: 5 }, ["hintsUsed"], { isSameVersionStale: true }),
    ).toBe(true);
  });

  it("checks an event without recording it", () => {
    const order = createRoomStateOrder();
    order.recordChange({ stateVersion: 7 }, ["executionInProgress"]);

    expect(order.isStale({ stateVersion: 6 }, ["executionInProgress"])).toBe(true);
    expect(order.isStale({ stateVersion: 8 }, ["executionInProgress"])).toBe(false);
    expect(order.isStale({ stateVersion: 7 }, ["executionInProgress"])).toBe(false);
  });

  it("resets nothing for a problem load at an applied version, and keeps newer fields", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(5));

    expect(order.acceptLoad(problemLoadedAt(5, "p1")).skipped).toEqual(LOAD_FIELDS);
    order.recordChange({ stateVersion: 7 }, ["pendingHintRequest"]);
    expect(order.acceptLoad(problemLoadedAt(6, "p1")).skipped).toEqual(["pendingHintRequest"]);
    expect(order.acceptSync(syncAt(5)).skipped).toEqual(LOAD_FIELDS);
  });

  describe("test case additions", () => {
    it("applies additions in any order after the last full list", () => {
      const order = createRoomStateOrder();
      order.acceptSync(syncAt(7));

      expect(order.recordTestCaseAdded({ testCase: CASE_B, stateVersion: 9 })).toBe(false);
      expect(order.recordTestCaseAdded({ testCase: CASE_A, stateVersion: 8 })).toBe(false);
    });

    it.each([
      ["an older", 8, 9],
      ["the same", 8, 8],
    ])("skips an addition at %s version as a full list already applied", (_name, added, sync) => {
      const order = createRoomStateOrder();
      order.acceptSync(syncAt(sync));

      expect(order.recordTestCaseAdded({ testCase: CASE_A, stateVersion: added })).toBe(true);
    });

    it("keeps a newer addition when an older full list arrives", () => {
      const order = createRoomStateOrder();
      order.recordTestCaseAdded({ testCase: CASE_B, stateVersion: 9 });

      const plan = order.acceptSync(syncAt(8, { customTestCases: [CASE_A] }));

      expect(plan.skipped).not.toContain("customTestCases");
      expect(plan.customTestCases).toEqual([CASE_A, CASE_B]);
      expect(
        order.acceptSync(syncAt(9, { customTestCases: [CASE_A, CASE_B] })).customTestCases,
      ).toEqual([CASE_A, CASE_B]);
    });

    it("skips an addition older than a problem load, and keeps a newer one through it", () => {
      const order = createRoomStateOrder();
      order.recordTestCaseAdded({ testCase: CASE_B, stateVersion: 11 });

      expect(order.acceptLoad(problemLoadedAt(10, "p1")).customTestCases).toEqual([CASE_B]);
      expect(order.recordTestCaseAdded({ testCase: CASE_A, stateVersion: 9 })).toBe(true);
    });
  });

  it("applies events without a version and keeps the order they don't carry", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(5));

    expect(order.acceptSync(syncAt(undefined)).skipped).toEqual([]);
    expect(order.recordChange({}, ["hintsUsed"])).toBe(false);
    expect(order.recordChange(undefined, ["hintsUsed"])).toBe(false);
    expect(order.acceptSync(syncAt(4)).skipped).toEqual(SYNC_FIELDS);
  });

  it.each([
    ["negative", -1],
    ["fractional", 3.5],
    ["text", "9"],
    ["null", null],
    ["past the safe integers", Number.MAX_SAFE_INTEGER + 2],
  ])("treats a %s version as no version", (_name, stateVersion) => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(5));

    expect(stateVersionOf({ stateVersion })).toBeUndefined();
    expect(order.recordChange({ stateVersion }, ["hintsUsed"])).toBe(false);
    expect(order.acceptSync(syncAt(5)).skipped).toEqual([]);
  });

  it.each([
    ["was created again with the same code", { createdAt: "2026-01-02T00:00:00.000Z" }],
    ["changed", { roomCode: "def-uvw" }],
  ])("starts over when the room %s", (_name, room) => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(9));
    order.recordTestCaseAdded({ testCase: CASE_A, stateVersion: 10 });

    const plan = order.acceptSync(syncAt(1, room));

    expect(plan).toEqual({ skipped: [], customTestCases: [] });
    expect(order.recordChange({ stateVersion: 1 }, ["hintsUsed"])).toBe(false);
  });
});
