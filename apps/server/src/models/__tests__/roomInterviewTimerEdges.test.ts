import { afterEach, describe, expect, it, vi } from "vitest";
import { Room } from "../Room.js";

describe("Room interview timer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("doesn't end a timer that hasn't started", () => {
    const room = new Room("abc-xyz", "interview");

    expect(room.endInterview()).toBe(false);
    expect(room.interviewEndedAt).toBeNull();
  });

  it("starts at the first pick in an interview room only", () => {
    const interview = new Room("abc-xyz", "interview");
    const collaboration = new Room("abc-xyz", "collaboration");

    interview.switchProblem("p1", 3);
    collaboration.switchProblem("p1", 3);

    expect(interview.interviewStartedAt).not.toBeNull();
    expect(collaboration.interviewStartedAt).toBeNull();
  });

  it("measures the elapsed time until the end, then keeps it", () => {
    vi.useFakeTimers({ now: new Date("2026-12-12T10:00:00.000Z") });
    const room = new Room("abc-xyz", "interview");
    room.switchProblem("p1", 3);
    vi.advanceTimersByTime(90_000);
    expect(room.toSyncPayload().interviewElapsedMs).toBe(90_000);

    expect(room.endInterview()).toBe(true);
    vi.advanceTimersByTime(60_000);

    expect(room.toSyncPayload().interviewElapsedMs).toBe(90_000);
    expect(room.endInterview()).toBe(false);
    expect(room.toSyncPayload().interviewEndedAt).toBe("2026-12-12T10:01:30.000Z");
  });

  it("keeps the start, the end and the target across a store round trip", () => {
    const room = new Room("abc-xyz", "interview");
    room.switchProblem("p1", 3);
    room.interviewTargetMinutes = 45;
    room.endInterview();

    const reloaded = Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));

    expect(reloaded.interviewStartedAt?.getTime()).toBe(room.interviewStartedAt?.getTime());
    expect(reloaded.interviewEndedAt?.getTime()).toBe(room.interviewEndedAt?.getTime());
    expect(reloaded.interviewTargetMinutes).toBe(45);
  });

  it("rejects a stored target outside the range", () => {
    const json = { ...new Room("abc-xyz", "interview").toJSON(), interviewTargetMinutes: 500 };

    expect(() => Room.fromJSON(json)).toThrow();
  });
});
