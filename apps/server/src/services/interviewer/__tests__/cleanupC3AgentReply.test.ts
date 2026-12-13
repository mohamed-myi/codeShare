import type { Problem } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createDeferredCompletion } from "../../../__tests__/helpers/deferredCompletion.js";
import { createLogger } from "../../../lib/logger.js";
import { Room } from "../../../models/Room.js";
import { InterviewerAgent, type InterviewerAgentDeps } from "../InterviewerAgent.js";

function problemWith(id: string, title: string): Problem {
  return {
    id,
    slug: title.toLowerCase().replace(/ /g, "-"),
    title,
    difficulty: "easy",
    category: "arrays",
    description: "...",
    constraints: [],
    solution: null,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

const problemA = problemWith("00000000-0000-4000-8000-00000000000a", "Two Sum");
const problemB = problemWith("00000000-0000-4000-8000-00000000000b", "Valid Parentheses");
const REPLY = "What is the complexity of that loop?";

describe("c3 entry 3: an AI reply keeps the problem it was asked about", () => {
  it("tags a reply with problem A when the room switches to B during the model call", async () => {
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const io = {
      to: () => ({
        emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
      }),
    } as unknown as Server;
    const room = new Room("abc-def", "collaboration");
    room.interviewerEnabled = true;
    room.problemId = problemA.id;
    const doc = new Y.Doc();
    let nowMs = 1_000_000;
    const { complete, resolveAll } = createDeferredCompletion();
    const deps: InterviewerAgentDeps = {
      io,
      logger: createLogger("silent"),
      room,
      rooms: { get: async () => room, update: async (mutate) => mutate(room) },
      durability: {
        persist: async () => true,
        holdsLease: async () => true,
        endSession: async () => undefined,
      },
      retainDoc: async () => ({ doc, release: () => undefined }),
      findProblem: vi.fn(async (id: string) => (id === problemB.id ? problemB : problemA)),
      complete,
      reserveLLMCall: vi.fn().mockResolvedValue(true),
      now: () => nowMs,
    };
    const agent = new InterviewerAgent(deps);
    await agent.tick();

    // An idle stall starts a model call for problem A.
    nowMs += 120_000;
    const pending = agent.tick();
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    // The room switches to problem B while the call is pending.
    room.problemId = problemB.id;
    await agent.tick();
    await vi.waitFor(() => expect(agent.problem?.id).toBe(problemB.id));

    resolveAll(JSON.stringify({ action: "ask", message: REPLY, lineRef: null }));
    await pending;

    const reply = emitted
      .filter((entry) => entry.event === SocketEvents.INTERVIEWER_MESSAGE)
      .map((entry) => entry.payload as { text: string; problemId: string })
      .find((message) => message.text === REPLY);
    expect(reply?.problemId).toBe(problemA.id);
  });
});
