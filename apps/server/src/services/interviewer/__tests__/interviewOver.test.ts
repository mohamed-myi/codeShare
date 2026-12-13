import type { Problem } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../../lib/logger.js";
import { Room } from "../../../models/Room.js";
import type { AgentDeps } from "../agentDeps.js";
import { InterviewerAgent } from "../InterviewerAgent.js";
import { canStartNextSession } from "../interviewerRoom.js";
import { decodeInterviewerState, encodeInterviewerState } from "../interviewerState.js";
import {
  OTHER_PROBLEM_ID,
  PROBLEM_ID,
  problem,
  scorecardResponse,
  storedState,
} from "./interviewerFixtures.js";

// AC-M17b (no new AI session after the end of an interview) and AC-NF2 (legacy transcript decode).

const otherProblem: Problem = {
  ...problem,
  id: OTHER_PROBLEM_ID,
  slug: "contains-duplicate",
  title: "Contains Duplicate",
};

/** An interview room whose timer ran on the first problem and then ended. */
function endedInterviewRoom(): Room {
  const room = new Room("abc-def", "interview");
  room.problemId = PROBLEM_ID;
  room.interviewStartedAt = new Date(Date.now() - 60_000);
  room.interviewEndedAt = new Date();
  return room;
}

/** The AI interviewer's session closed on the first problem, and the room moved on. */
function closedSessionThenPick(room: Room): Room {
  room.interviewerEnabled = true;
  room.interviewerSessionId = null;
  room.interviewerEndedProblemId = PROBLEM_ID;
  room.problemId = OTHER_PROBLEM_ID;
  return room;
}

describe("the AI session after the end of an interview (AC-M17b)", () => {
  it("reads as ended after a pick once the session closed, so no next session starts", () => {
    const room = closedSessionThenPick(endedInterviewRoom());

    expect(room.isInterviewerSessionEnded()).toBe(true);
    expect(room.toSyncPayload().isInterviewerSessionEnded).toBe(true);
    expect(canStartNextSession(room)).toBe(false);
  });

  it("reads as ended with no problem moved to, when no session was ever open", () => {
    const room = endedInterviewRoom();
    room.interviewerEnabled = true;
    room.interviewerSessionId = null;
    room.interviewerEndedProblemId = null;

    expect(room.isInterviewerSessionEnded()).toBe(true);
    expect(canStartNextSession(room)).toBe(false);

    // A room with the AI off never reads as "session ended".
    room.interviewerEnabled = false;
    expect(room.isInterviewerSessionEnded()).toBe(false);
  });

  it("keeps an open session, such as one reopened after a failed scorecard, not ended", () => {
    const room = closedSessionThenPick(endedInterviewRoom());
    expect(room.isInterviewerSessionEnded()).toBe(true);

    room.interviewerSessionId = "session-1";

    expect(room.isInterviewerSessionEnded()).toBe(false);
  });

  it("still lets a switch start a new session while the timer runs and in Collaboration rooms", () => {
    const ended = closedSessionThenPick(endedInterviewRoom());
    expect(canStartNextSession(ended)).toBe(false);

    const running = closedSessionThenPick(endedInterviewRoom());
    running.interviewEndedAt = null;
    expect(running.isInterviewerSessionEnded()).toBe(false);
    expect(canStartNextSession(running)).toBe(true);

    const collaboration = new Room("abc-def", "collaboration");
    closedSessionThenPick(collaboration);
    expect(collaboration.isInterviewerSessionEnded()).toBe(false);
    expect(canStartNextSession(collaboration)).toBe(true);
  });
});

describe("a pick after a failed scorecard in an ended interview (AC-M17b)", () => {
  const agents: InterviewerAgent[] = [];

  afterEach(() => {
    for (const agent of agents.splice(0)) agent.destroy();
  });

  function createHarness() {
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const io = {
      to: () => ({
        emit: (event: string, payload: unknown) => {
          emitted.push({ event, payload });
          return true;
        },
      }),
    } as unknown as Server;
    const room = new Room("abc-def", "interview");
    room.problemId = PROBLEM_ID;
    room.interviewStartedAt = new Date(Date.now() - 60_000);
    room.interviewerEnabled = true;
    room.interviewerSessionId = "session-1";
    const complete = vi
      .fn()
      .mockRejectedValueOnce(new Error("model down"))
      .mockResolvedValue(scorecardResponse);
    const findProblem = vi.fn(async (id: string) =>
      id === PROBLEM_ID ? problem : id === OTHER_PROBLEM_ID ? otherProblem : null,
    );
    const deps: AgentDeps = {
      io,
      logger: createLogger("silent"),
      room,
      rooms: { get: async () => room, update: async (mutate) => mutate(room) },
      durability: {
        persist: async () => true,
        holdsLease: async () => true,
        endSession: async () => undefined,
      },
      retainDoc: async () => ({ doc: new Y.Doc(), release: () => undefined }),
      findProblem,
      complete,
      reserveLLMCall: vi.fn().mockResolvedValue(true),
      evaluationIntervalMs: 60_000,
      now: () => 1_000_000,
    };
    const agent = new InterviewerAgent(deps);
    agents.push(agent);
    const ofEvent = (event: string) =>
      emitted.filter((entry) => entry.event === event).map((entry) => entry.payload);
    const greetings = () =>
      ofEvent(SocketEvents.INTERVIEWER_MESSAGE).filter(
        (message) => (message as { trigger?: string }).trigger === "session_start",
      );
    return { agent, room, complete, ofEvent, greetings };
  }

  it("doesn't greet the new problem, and a retried End scores the problem it was on", async () => {
    const harness = createHarness();
    await harness.agent.start();
    expect(harness.greetings()).toHaveLength(1);
    harness.room.endInterview();
    await harness.agent.endInterview();
    expect(harness.ofEvent(SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    expect(harness.room.interviewerSessionId).toBe("session-1");

    harness.room.problemId = OTHER_PROBLEM_ID;
    await harness.agent.tick();
    await harness.agent.tick();

    expect(harness.greetings()).toHaveLength(1);
    await harness.agent.endInterview();
    const ready = harness.ofEvent(SocketEvents.SCORECARD_READY);
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ problemTitle: "Two Sum" });
    expect(harness.greetings()).toHaveLength(1);
  });
});

describe("decoding a stored AI interviewer state (AC-NF2)", () => {
  function encodedWith(change: (json: Record<string, unknown>) => void): string {
    const json = JSON.parse(encodeInterviewerState(storedState())) as Record<string, unknown>;
    change(json);
    return JSON.stringify(json);
  }

  it("keeps a message with no problem id under the placeholder legacy when none is armed", () => {
    const raw = encodedWith((json) => {
      json.armedProblemId = null;
      for (const stored of json.transcript as Array<Record<string, unknown>>) {
        delete stored.problemId;
      }
    });

    const transcript = decodeInterviewerState(raw).transcript;

    expect(transcript).toHaveLength(2);
    expect(transcript.map((message) => message.problemId)).toEqual(["legacy", "legacy"]);
    expect(transcript.map((message) => message.text)).toEqual(["message 0", "message 1"]);
  });

  it("drops no message when only some lack a problem id and none is armed", () => {
    const raw = encodedWith((json) => {
      json.armedProblemId = null;
      const [first] = json.transcript as Array<Record<string, unknown>>;
      if (first) delete first.problemId;
    });

    const transcript = decodeInterviewerState(raw).transcript;

    expect(transcript).toHaveLength(2);
    expect(transcript[0]?.problemId).toBe("legacy");
    expect(transcript[1]?.problemId).toBe(PROBLEM_ID);
  });
});
