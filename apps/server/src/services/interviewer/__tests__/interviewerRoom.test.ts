import { describe, expect, it } from "vitest";
import { Room, SCORECARD_STALE_MS } from "../../../models/Room.js";
import {
  activeSessionOf,
  disableInterviewerOn,
  enableInterviewerOn,
  endSessionOn,
  finishScorecardOn,
  reserveInterventionOn,
  reserveScorecardOn,
  returnScorecardOn,
  startNextSessionOn,
} from "../interviewerRoom.js";
import { OTHER_PROBLEM_ID, PROBLEM_ID } from "./interviewerFixtures.js";

const ATTEMPT_ID = "attempt-1";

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

    expect(endSessionOn(room, { sessionId: "session-0", problemId: PROBLEM_ID })).toBeNull();
    expect(endSessionOn(room, { sessionId: "session-1", problemId: PROBLEM_ID })).toMatchObject({
      isInterviewerSessionEnded: true,
    });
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

describe("pending scorecards", () => {
  function reservedRoom(now = Date.now()): Room {
    const room = roomWithProblem();
    enableInterviewerOn(room, "session-1");
    reserveScorecardOn(room, { limit: 3, trigger: "solved", now, id: ATTEMPT_ID });
    return room;
  }

  it("shows a reserved scorecard as pending until its slot is given back", () => {
    const room = reservedRoom();
    expect(room.toSyncPayload().isScorecardPending).toBe(true);
    expect(room.pendingScorecard()?.trigger).toBe("solved");

    returnScorecardOn(room, ATTEMPT_ID);

    expect(room.toSyncPayload().isScorecardPending).toBe(false);
  });

  it("clears a pending scorecard when it fails, the session ends or the interviewer is off", () => {
    const finishes = [
      (room: Room) => finishScorecardOn(room, ATTEMPT_ID),
      (room: Room) => endSessionOn(room, { sessionId: "session-1", problemId: PROBLEM_ID }),
      disableInterviewerOn,
    ];
    for (const finish of finishes) {
      const room = reservedRoom();

      finish(room);

      expect(room.pendingScorecard()).toBeNull();
    }
  });

  it("marks nothing pending when the cap rejects the scorecard", () => {
    const room = roomWithProblem();

    reserveScorecardOn(room, { limit: 0, trigger: "session_end", now: Date.now(), id: ATTEMPT_ID });

    expect(room.toSyncPayload().isScorecardPending).toBe(false);
  });

  it("leaves another attempt's pending scorecard and slot alone", () => {
    const room = reservedRoom();

    expect(finishScorecardOn(room, "older-attempt")).toBe(false);
    expect(returnScorecardOn(room, "older-attempt")).toBe(false);

    expect(room.pendingScorecard()?.id).toBe(ATTEMPT_ID);
    expect(room.interviewerScorecardsUsed).toBe(1);
    expect(finishScorecardOn(room, ATTEMPT_ID)).toBe(true);
    expect(finishScorecardOn(room, ATTEMPT_ID)).toBe(false);
  });

  it("shows a scorecard pending past the stale limit as not pending", () => {
    const room = reservedRoom(Date.now() - SCORECARD_STALE_MS - 1);

    expect(room.toSyncPayload().isScorecardPending).toBe(false);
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

    const options = { limit: 1, trigger: "session_end", now: Date.now(), id: ATTEMPT_ID } as const;

    expect(reserveScorecardOn(room, options)).toEqual({ reserved: true, used: 1 });
    expect(reserveScorecardOn(room, options)).toEqual({ reserved: false, used: 1 });
    expect(returnScorecardOn(room, ATTEMPT_ID)).toBe(true);
    expect(room.interviewerScorecardsUsed).toBe(0);
    expect(returnScorecardOn(room, ATTEMPT_ID)).toBe(false);
    expect(room.interviewerScorecardsUsed).toBe(0);
  });
});
