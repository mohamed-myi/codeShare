import { describe, expect, it } from "vitest";
import { createRoomStateOrder, stateVersionOf } from "../providers/roomStateOrder.ts";
import { syncAt } from "./utils/roomOrderFixtures.ts";

describe("room state order", () => {
  it("drops a full state older than any event applied, and applies an equal one", () => {
    const order = createRoomStateOrder();

    expect(order.acceptSync(syncAt(5))).toBe(true);
    expect(order.recordPartial({ stateVersion: 7 })).toBe(false);

    expect(order.acceptSync(syncAt(6))).toBe(false);
    expect(order.acceptSync(syncAt(7))).toBe(true);
    expect(order.highestVersion()).toBe(7);
  });

  it("marks a partial stale only when its own fields have a newer version", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(5));
    order.recordPartial({ stateVersion: 6 });

    expect(order.recordPartial({ stateVersion: 5 }, ["problem", "hint"])).toBe(false);
    expect(order.recordPartial({ stateVersion: 4 }, ["interviewer"])).toBe(true);
  });

  it("compares a partial with the newest of all the fields it sets", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(5));
    order.recordPartial({ stateVersion: 7 }, ["hint"]);

    expect(order.recordPartial({ stateVersion: 6 }, ["problem"])).toBe(false);
    expect(order.recordPartial({ stateVersion: 6 }, ["problem", "hint"])).toBe(true);
  });

  it("never marks a partial without fields stale, and raises the order with it", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(9));

    expect(order.recordPartial({ stateVersion: 3 })).toBe(false);
    expect(order.highestVersion()).toBe(9);
    expect(order.recordPartial({ stateVersion: 10 })).toBe(false);
    expect(order.acceptSync(syncAt(9))).toBe(false);
  });

  it("applies events without a version, and keeps the order they don't carry", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(5));

    expect(order.acceptSync(syncAt(undefined))).toBe(true);
    expect(order.recordPartial({}, ["hint"])).toBe(false);
    expect(order.recordPartial(undefined, ["hint"])).toBe(false);
    expect(order.acceptSync(syncAt(4))).toBe(false);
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
    expect(order.recordPartial({ stateVersion }, ["hint"])).toBe(false);
    expect(order.highestVersion()).toBe(5);
    expect(order.acceptSync(syncAt(6))).toBe(true);
  });

  it("starts over from this user's own join, keeping the join's version", () => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(9));
    order.recordPartial({ stateVersion: 9 }, ["problem"]);

    order.restart({ stateVersion: 3 });

    expect(order.highestVersion()).toBe(3);
    expect(order.acceptSync(syncAt(2))).toBe(false);
    expect(order.recordPartial({ stateVersion: 3 }, ["problem"])).toBe(false);
    expect(order.acceptSync(syncAt(3))).toBe(true);
  });

  it.each([
    ["was created again with the same code", { createdAt: "2026-01-02T00:00:00.000Z" }],
    ["changed", { roomCode: "def-uvw" }],
  ])("starts over when the room %s", (_name, room) => {
    const order = createRoomStateOrder();
    order.acceptSync(syncAt(9));
    order.recordPartial({ stateVersion: 9 }, ["hint"]);

    expect(order.acceptSync(syncAt(1, room))).toBe(true);
    expect(order.highestVersion()).toBe(1);
    expect(order.recordPartial({ stateVersion: 1 }, ["hint"])).toBe(false);
  });
});
