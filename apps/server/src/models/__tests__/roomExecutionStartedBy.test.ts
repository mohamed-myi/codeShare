import { describe, expect, it } from "vitest";
import { Room } from "../Room.js";

type Json = Record<string, unknown>;

/** A room as stored before the run's starter was kept, with a run in progress. */
function storedBeforeStarterJson(): Json {
  const room = new Room("abc-xyz", "collaboration");
  room.addUser("Alex", "peer", "socket-1");
  const json = JSON.parse(JSON.stringify(room.toJSON())) as Json;
  delete json.executionStartedBy;
  json.executionInProgress = true;
  json.executionStartedAt = new Date().toISOString();
  json.executionClaim = "claim-1";
  return json;
}

describe("room state: who started the run", () => {
  it("has no starter in a new room's state", () => {
    const room = new Room("abc-xyz", "collaboration");

    expect(room.toSyncPayload()).toHaveProperty("executionStartedBy", null);
  });

  it("loads a room stored before the starter was kept with no starter", () => {
    const room = Room.fromJSON(storedBeforeStarterJson());

    const state = room.toSyncPayload();

    expect(state.executionInProgress).toBe(true);
    expect(state).toHaveProperty("executionStartedBy", null);
  });

  it("keeps no starter after a round trip of a room stored before it was kept", () => {
    const room = Room.fromJSON(storedBeforeStarterJson());

    const reloaded = Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));

    expect(reloaded.toSyncPayload()).toHaveProperty("executionStartedBy", null);
  });
});
