import { describe, expect, it } from "vitest";
import { Room } from "../Room.js";

// d02-solution-reveal-state: the stored reveal (AC-M4a, AC-M4c) with R-1. The room keeps the id
// of the problem whose solution was shown in the top-level stored field solutionShownProblemId,
// default null (a top-level field with a default needs no schema version bump). Room state says isSolutionShown.

type Json = Record<string, unknown>;

const FIRST_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ID = "22222222-2222-4222-8222-222222222222";

function storedInterviewRoom(fields: Json = {}): Json {
  const room = new Room("abc-xyz", "interview");
  room.addUser("Ivy", "interviewer", "socket-1");
  room.addUser("Cal", "candidate", "socket-2");
  room.switchProblem(FIRST_ID, 0);
  const json = room.toJSON() as unknown as Json;
  delete json.solutionShownProblemId;
  return { ...json, ...fields };
}

function shownFlag(room: Room): unknown {
  return (room.toSyncPayload() as unknown as Json).isSolutionShown;
}

describe("the stored reveal (solutionShownProblemId)", () => {
  it("starts as null on a new room and says isSolutionShown false", () => {
    const room = new Room("abc-xyz", "interview");

    expect((room.toJSON() as unknown as Json).solutionShownProblemId).toBeNull();
    expect(shownFlag(room)).toBe(false);
  });

  it("defaults to null when a stored room from an older release has no such field", () => {
    const room = Room.fromJSON(storedInterviewRoom());

    expect((room.toJSON() as unknown as Json).solutionShownProblemId).toBeNull();
    expect(shownFlag(room)).toBe(false);
  });

  it("says isSolutionShown true when it names the current problem, and keeps it on write-back", () => {
    const room = Room.fromJSON(storedInterviewRoom({ solutionShownProblemId: FIRST_ID }));

    expect(shownFlag(room)).toBe(true);
    // The stored field itself never goes to clients.
    expect(room.toSyncPayload()).not.toHaveProperty("solutionShownProblemId");
    expect((room.toJSON() as unknown as Json).solutionShownProblemId).toBe(FIRST_ID);
    expect(shownFlag(Room.fromJSON(room.toJSON()))).toBe(true);
  });

  it("says isSolutionShown false when it names another problem", () => {
    const room = Room.fromJSON(storedInterviewRoom({ solutionShownProblemId: SECOND_ID }));

    expect(shownFlag(room)).toBe(false);
  });

  it("says isSolutionShown false when no problem is picked", () => {
    const json = storedInterviewRoom({ solutionShownProblemId: FIRST_ID });
    json.problemId = null;

    expect(shownFlag(Room.fromJSON(json))).toBe(false);
  });

  it("rejects a stored value that is neither a string nor null", () => {
    expect(() => Room.fromJSON(storedInterviewRoom({ solutionShownProblemId: 42 }))).toThrow();
  });

  it("goes back to null on a switch, also a switch back to the shown problem (AC-M4c)", () => {
    const room = Room.fromJSON(storedInterviewRoom({ solutionShownProblemId: FIRST_ID }));

    room.switchProblem(SECOND_ID, 0);
    expect((room.toJSON() as unknown as Json).solutionShownProblemId).toBeNull();
    expect(shownFlag(room)).toBe(false);

    room.switchProblem(FIRST_ID, 0);
    expect(shownFlag(room)).toBe(false);
  });
});
