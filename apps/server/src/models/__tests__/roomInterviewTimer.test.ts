import { describe, expect, it } from "vitest";
import { Room } from "../Room.js";

type Json = Record<string, unknown>;

/** Stored timer keys start with "interview" but aren't the AI interviewer's "interviewer" keys. */
function isTimerKey(key: string): boolean {
  return key.startsWith("interview") && !key.startsWith("interviewer");
}

/** A room as stored before the interview timer was kept. */
function storedBeforeTimerJson(mode: "collaboration" | "interview"): Json {
  const room = new Room("abc-xyz", mode);
  room.addUser("Ivy", "interviewer", "socket-1");
  const json = JSON.parse(JSON.stringify(room.toJSON())) as Json;
  for (const key of Object.keys(json)) {
    if (isTimerKey(key)) delete json[key];
  }
  return json;
}

function timerOf(room: Room): Record<string, unknown> {
  const state = room.toSyncPayload() as unknown as Json;
  return {
    interviewStartedAt: state.interviewStartedAt,
    interviewEndedAt: state.interviewEndedAt,
    interviewTargetMinutes: state.interviewTargetMinutes,
    interviewElapsedMs: state.interviewElapsedMs,
  };
}

describe("room state: interview timer", () => {
  it.each([
    "interview",
    "collaboration",
  ] as const)("has a timer that hasn't started in a new %s room's state", (mode) => {
    const state = new Room("abc-xyz", mode).toSyncPayload();

    expect(state).toHaveProperty("interviewStartedAt", null);
    expect(state).toHaveProperty("interviewEndedAt", null);
    expect(state).toHaveProperty("interviewTargetMinutes", null);
    expect(state).toHaveProperty("interviewElapsedMs");
    expect(timerOf(new Room("abc-xyz", mode)).interviewElapsedMs ?? 0).toBe(0);
  });

  it("loads a room stored before the timer was kept with a timer that hasn't started", () => {
    const room = Room.fromJSON(storedBeforeTimerJson("interview"));

    const timer = timerOf(room);

    expect(timer.interviewStartedAt).toBeNull();
    expect(timer.interviewEndedAt).toBeNull();
    expect(timer.interviewTargetMinutes).toBeNull();
    expect(timer.interviewElapsedMs ?? 0).toBe(0);
  });

  it("keeps the timer fields across a round trip of a room stored before them", () => {
    const room = Room.fromJSON(storedBeforeTimerJson("interview"));

    const reloaded = Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));

    expect(timerOf(reloaded)).toEqual(timerOf(room));
    expect(reloaded.toSyncPayload()).toHaveProperty("interviewStartedAt", null);
  });
});
