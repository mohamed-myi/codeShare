import { describe, expect, it } from "vitest";
import { Room } from "../../../models/Room.js";
import {
  activeSessionOf,
  disableInterviewerOn,
  enableInterviewerOn,
  endSessionOn,
  reserveInterventionOn,
  reserveScorecardOn,
  returnScorecardOn,
  startNextSessionOn,
} from "../interviewerRoom.js";
import { OTHER_PROBLEM_ID, PROBLEM_ID } from "./interviewerFixtures.js";

function roomWithProblem(): Room {
  const room = new Room("abc-xyz", "collaboration");
  room.problemId = PROBLEM_ID;
  return room;
}

describe("interviewer room sessions", () => {
  it("starts a session when the interviewer is turned on", () => {
    const room = roomWithProblem();

    const result = enableInterviewerOn(room, "session-1");

    expect(result.sessionId).toBe("session-1");
    expect(result.sync.interviewerEnabled).toBe(true);
    expect(activeSessionOf(room)).toBe("session-1");
  });

  it("keeps the running session when it is turned on again", () => {
    const room = roomWithProblem();
    enableInterviewerOn(room, "session-1");

    expect(enableInterviewerOn(room, "session-2").sessionId).toBe("session-1");
  });

  it("clears the session when the interviewer is turned off", () => {
    const room = roomWithProblem();
    enableInterviewerOn(room, "session-1");

    disableInterviewerOn(room);

    expect(room.interviewerEnabled).toBe(false);
    expect(activeSessionOf(room)).toBeNull();
  });

  it("returns sync payloads that share nothing with the room", () => {
    const room = roomWithProblem();
    room.customTestCases.push({ input: { n: 1 }, expectedOutput: 1 });

    enableInterviewerOn(room, "session-1").sync.customTestCases.pop();
    disableInterviewerOn(room).sync.customTestCases.pop();

    expect(room.customTestCases).toHaveLength(1);
  });

  it("ends only the session it names", () => {
    const room = roomWithProblem();
    enableInterviewerOn(room, "session-1");

    expect(endSessionOn(room, { sessionId: "session-0", problemId: PROBLEM_ID })).toBe(false);
    expect(endSessionOn(room, { sessionId: "session-1", problemId: PROBLEM_ID })).toBe(true);
    expect(room.interviewerEnabled).toBe(true);
    expect(activeSessionOf(room)).toBeNull();
  });

  it("starts the next session only after the problem changes", () => {
    const room = roomWithProblem();
    enableInterviewerOn(room, "session-1");
    endSessionOn(room, { sessionId: "session-1", problemId: PROBLEM_ID });

    expect(startNextSessionOn(room, "session-2")).toBeNull();
    room.problemId = OTHER_PROBLEM_ID;
    expect(startNextSessionOn(room, "session-2")).toBe("session-2");
    expect(startNextSessionOn(room, "session-3")).toBe("session-2");
  });

  it("remembers the ended problem for the next session until the interviewer is turned off", () => {
    const room = roomWithProblem();
    enableInterviewerOn(room, "session-1");
    endSessionOn(room, { sessionId: "session-1", problemId: PROBLEM_ID });
    room.problemId = OTHER_PROBLEM_ID;

    startNextSessionOn(room, "session-2");
    expect(room.interviewerEndedProblemId).toBe(PROBLEM_ID);

    disableInterviewerOn(room);
    expect(room.interviewerEndedProblemId).toBeNull();
  });

  it("starts no session while the interviewer is off", () => {
    const room = roomWithProblem();

    expect(startNextSessionOn(room, "session-1")).toBeNull();
  });
});

describe("ended sessions in the room sync", () => {
  it("shows an ended session only while the room stays on the ended problem", () => {
    const room = roomWithProblem();
    enableInterviewerOn(room, "session-1");
    expect(room.toSyncPayload().isInterviewerSessionEnded).toBe(false);

    endSessionOn(room, { sessionId: "session-1", problemId: PROBLEM_ID });
    expect(room.toSyncPayload().isInterviewerSessionEnded).toBe(true);

    room.problemId = OTHER_PROBLEM_ID;
    expect(room.toSyncPayload().isInterviewerSessionEnded).toBe(false);
  });

  it("shows no ended session once the interviewer is off", () => {
    const room = roomWithProblem();
    enableInterviewerOn(room, "session-1");
    endSessionOn(room, { sessionId: "session-1", problemId: PROBLEM_ID });

    expect(disableInterviewerOn(room).sync.isInterviewerSessionEnded).toBe(false);
  });
});

describe("interviewer room budgets", () => {
  const limits = { maxInterventions: 2, cooldownMs: 1_000 };

  it("reserves an intervention and starts the cooldown", () => {
    const room = roomWithProblem();

    const result = reserveInterventionOn(room, { ...limits, now: 5_000, bypassCooldown: false });

    expect(result).toEqual({ reserved: true, used: 1, lastAt: 5_000 });
  });

  it("refuses during the cooldown unless the trigger bypasses it", () => {
    const room = roomWithProblem();
    reserveInterventionOn(room, { ...limits, now: 5_000, bypassCooldown: false });

    expect(reserveInterventionOn(room, { ...limits, now: 5_500, bypassCooldown: false })).toEqual({
      reserved: false,
      used: 1,
      lastAt: 5_000,
    });
    expect(
      reserveInterventionOn(room, { ...limits, now: 5_500, bypassCooldown: true }).reserved,
    ).toBe(true);
  });

  it("refuses at the cap even when the trigger bypasses the cooldown", () => {
    const room = roomWithProblem();
    room.interviewerInterventionsUsed = 2;

    const result = reserveInterventionOn(room, { ...limits, now: 9_000, bypassCooldown: true });

    expect(result.reserved).toBe(false);
    expect(room.interviewerInterventionsUsed).toBe(2);
  });

  it("reserves scorecards up to the limit and gives a slot back", () => {
    const room = roomWithProblem();

    expect(reserveScorecardOn(room, 1)).toEqual({ reserved: true, used: 1 });
    expect(reserveScorecardOn(room, 1)).toEqual({ reserved: false, used: 1 });
    expect(returnScorecardOn(room)).toBe(0);
    expect(returnScorecardOn(room)).toBe(0);
  });
});
