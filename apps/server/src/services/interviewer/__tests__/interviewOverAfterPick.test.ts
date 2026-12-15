import type { ExecutionResult, Problem } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../../lib/logger.js";
import { Room } from "../../../models/Room.js";
import type { AgentDeps } from "../agentDeps.js";
import { InterviewerAgent } from "../InterviewerAgent.js";
import { INTERVIEW_OVER } from "../interviewerRoom.js";
import { OTHER_PROBLEM_ID, PROBLEM_ID, problem, scorecardResponse } from "./interviewerFixtures.js";

// AC-M17b: after the end and a failed scorecard, the session stays on its problem, so events
// from a problem picked later don't reach it.

const otherProblem: Problem = {
  ...problem,
  id: OTHER_PROBLEM_ID,
  slug: "contains-duplicate",
  title: "Contains Duplicate",
};

const passingSubmit: ExecutionResult = {
  type: "submit",
  passed: 10,
  total: 10,
  firstFailure: null,
};

const failedRun: ExecutionResult = {
  type: "run",
  passed: 1,
  total: 3,
  cases: [],
  userStdout: "",
};

function interviewRoom(problemId: string): Room {
  const room = new Room("abc-def", "interview");
  room.problemId = problemId;
  room.interviewStartedAt = new Date(Date.now() - 60_000);
  room.interviewerEnabled = true;
  room.interviewerSessionId = "session-1";
  return room;
}

const agents: InterviewerAgent[] = [];

afterEach(() => {
  for (const agent of agents.splice(0)) agent.destroy();
});

/**
 * The room store holds `stored`; the agent keeps the room from its last read, so a test can
 * replace the stored room to make a pick the agent hasn't read yet.
 */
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
  const store = { room: interviewRoom(PROBLEM_ID) };
  const complete = vi
    .fn()
    .mockRejectedValueOnce(new Error("model down"))
    .mockResolvedValue(scorecardResponse);
  const deps: AgentDeps = {
    io,
    logger: createLogger("silent"),
    room: store.room,
    rooms: {
      get: async () => store.room,
      update: async (mutate) => mutate(store.room),
    },
    durability: {
      persist: async () => true,
      holdsLease: async () => true,
      endSession: async () => undefined,
    },
    retainDoc: async () => ({ doc: new Y.Doc(), release: () => undefined }),
    findProblem: vi.fn(async (id: string) =>
      id === PROBLEM_ID ? problem : id === OTHER_PROBLEM_ID ? otherProblem : null,
    ),
    complete,
    reserveLLMCall: vi.fn().mockResolvedValue(true),
    evaluationIntervalMs: 60_000,
    now: () => 1_000_000,
  };
  const agent = new InterviewerAgent(deps);
  agents.push(agent);
  const ofEvent = (event: string) =>
    emitted.filter((entry) => entry.event === event).map((entry) => entry.payload);

  /** Starts, ends the interview, and fails the first scorecard. */
  async function endWithFailedScorecard(): Promise<void> {
    await agent.start();
    store.room.endInterview();
    await agent.endInterview();
    expect(ofEvent(SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(1);
  }

  /** The interviewer picks the second problem; the store has it, the agent hasn't read it. */
  function pickOther(): void {
    const picked = interviewRoom(OTHER_PROBLEM_ID);
    picked.interviewStartedAt = store.room.interviewStartedAt;
    picked.interviewEndedAt = store.room.interviewEndedAt;
    store.room = picked;
  }

  return { agent, store, complete, ofEvent, endWithFailedScorecard, pickOther };
}

describe("events after a pick in an ended interview (AC-M17b)", () => {
  it("drops a passing Submit on the new problem, even before a tick reads the pick", async () => {
    const harness = createHarness();
    await harness.endWithFailedScorecard();
    const history = harness.agent.snapshot().history;
    harness.pickOther();

    await harness.agent.handleExecutionResult(passingSubmit);
    await harness.agent.tick();
    await harness.agent.handleExecutionResult(passingSubmit);

    expect(harness.agent.snapshot().history).toEqual(history);
    expect(harness.agent.getStatePayload().phase).not.toBe("wrapped");
    expect(harness.ofEvent(SocketEvents.SCORECARD_READY)).toHaveLength(0);
    expect(harness.ofEvent(SocketEvents.SCORECARD_PENDING)).toHaveLength(1);
    expect(harness.complete).toHaveBeenCalledTimes(1);
  });

  it("drops a failed run and a custom test on the new problem, with no nudge", async () => {
    const harness = createHarness();
    await harness.endWithFailedScorecard();
    const history = harness.agent.snapshot().history;
    const messages = harness.ofEvent(SocketEvents.INTERVIEWER_MESSAGE).length;
    harness.pickOther();

    await harness.agent.handleExecutionResult(failedRun);
    await harness.agent.noteCustomTestAdded();

    expect(harness.agent.snapshot().history).toEqual(history);
    expect(harness.ofEvent(SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(messages);
    expect(harness.complete).toHaveBeenCalledTimes(1);
  });

  it("answers chat on the new problem with the interview-over error, and keeps it out of the transcript", async () => {
    const harness = createHarness();
    await harness.endWithFailedScorecard();
    const transcript = harness.agent.snapshot().transcript;
    harness.pickOther();

    await harness.agent.handleUserMessage("Next one?", "Cam", "candidate-socket");

    expect(harness.agent.snapshot().transcript).toEqual(transcript);
    expect(harness.ofEvent(SocketEvents.INTERVIEWER_ERROR).at(-1)).toEqual({
      message: INTERVIEW_OVER,
    });
    expect(harness.complete).toHaveBeenCalledTimes(1);
  });

  it("still takes a Submit on the problem the session is on, and scores it", async () => {
    const harness = createHarness();
    await harness.endWithFailedScorecard();

    await harness.agent.handleExecutionResult(passingSubmit);

    await vi.waitFor(() => {
      expect(harness.ofEvent(SocketEvents.SCORECARD_READY)).toHaveLength(1);
    });
    expect(harness.ofEvent(SocketEvents.SCORECARD_READY)[0]).toMatchObject({
      problemTitle: "Two Sum",
    });
    expect(harness.agent.snapshot().history.solved).toBe(true);
  });
});
