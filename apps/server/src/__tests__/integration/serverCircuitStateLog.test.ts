import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CircuitState } from "../../lib/circuitBreaker.js";
import { createRoomBus, type RoomBus } from "../../lib/roomBus.js";
import { createRoomRuntime, type RoomRuntime } from "../../lib/roomRuntime.js";
import { type ServerResources, setupUpgradeRouting } from "../../server.js";
import { createTestConfig } from "../helpers/configHelper.js";
import { createCapturingLogger } from "../helpers/logCaptureHelper.js";

// AC-XC3: the server wires a state change logger into all 3 breakers (code runner, AI hints,
// AI interviewer), so each change logs circuit_state_changed with the right dependency name.

type OnChange = (from: CircuitState, to: CircuitState) => void;

const captured = vi.hoisted(() => ({
  judge0: undefined as unknown,
  groq: undefined as unknown,
  openai: undefined as unknown,
}));

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    countHidden: vi.fn(),
    maxOrderIndex: vi.fn(),
    createMany: vi.fn(),
    findVisible: vi.fn(),
    findByProblemId: vi.fn(),
  },
  boilerplateRepository: { findByProblemAndLanguage: vi.fn() },
  problemRepository: { findById: vi.fn(), findAll: vi.fn().mockResolvedValue([]) },
}));

vi.mock("../../clients/Judge0Client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../clients/Judge0Client.js")>();
  return {
    ...actual,
    createJudge0Client: (...args: unknown[]) => {
      captured.judge0 = args[1];
      return (actual.createJudge0Client as (...a: unknown[]) => unknown)(...args);
    },
  };
});

vi.mock("../../clients/GroqClient.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../clients/GroqClient.js")>();
  return {
    ...actual,
    createGroqClient: (...args: unknown[]) => {
      captured.groq = args[1];
      return (actual.createGroqClient as (...a: unknown[]) => unknown)(...args);
    },
  };
});

vi.mock("../../clients/OpenAIClient.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../clients/OpenAIClient.js")>();
  return {
    ...actual,
    createOpenAIClient: (...args: unknown[]) => {
      captured.openai = args[1];
      return (actual.createOpenAIClient as (...a: unknown[]) => unknown)(...args);
    },
  };
});

function handlerFrom(options: unknown): OnChange {
  const handler = (options as { onCircuitStateChange?: unknown } | undefined)?.onCircuitStateChange;
  expect(typeof handler).toBe("function");
  return handler as OnChange;
}

describe("server breaker wiring (AC-XC3)", () => {
  let runtime: RoomRuntime | undefined;
  let bus: RoomBus | undefined;
  let resources: ServerResources | undefined;
  let httpServer: http.Server | undefined;

  afterEach(async () => {
    resources?.io.close();
    resources?.wss.close();
    await resources?.yjsDocs.close();
    await resources?.interviewers?.close();
    await runtime?.deadlines.stop();
    await runtime?.closures.close();
    await bus?.close();
    httpServer?.close();
    resources = undefined;
    runtime = undefined;
    bus = undefined;
    httpServer = undefined;
    captured.judge0 = undefined;
    captured.groq = undefined;
    captured.openai = undefined;
  });

  it("passes a handler to the Judge0, Groq and OpenAI clients that logs each change", async () => {
    const logs = createCapturingLogger();
    const config = createTestConfig({
      STATE_STORE: "memory",
      GROQ_API_KEY: "groq-test-key",
      OPENAI_API_KEY: "openai-test-key",
    });
    bus = createRoomBus({ kind: "memory", keyPrefix: "test:", logger: logs.logger });
    runtime = createRoomRuntime({
      config,
      logger: logs.logger,
      bus,
      instanceId: "11111111-1111-4111-8111-111111111111",
    });
    httpServer = http.createServer();

    resources = await setupUpgradeRouting(httpServer, config, logs.logger, undefined, {
      roomStore: runtime.store,
      deadlines: runtime.deadlines,
      roomTimers: runtime.timers,
      instance: runtime.instance,
      onRoomDestroy: runtime.closures.onRoomDestroy,
      onRoomRemovedHere: runtime.closures.onRoomRemovedHere,
      interviewerBackend: runtime.interviewerBackend,
    });

    handlerFrom(captured.judge0)("closed", "open");
    handlerFrom(captured.groq)("open", "half_open");
    handlerFrom(captured.openai)("half_open", "closed");

    expect(logs.byEvent("circuit_state_changed")).toEqual([
      expect.objectContaining({ dependency: "judge0", from_state: "closed", to_state: "open" }),
      expect.objectContaining({ dependency: "groq", from_state: "open", to_state: "half_open" }),
      expect.objectContaining({
        dependency: "openai",
        from_state: "half_open",
        to_state: "closed",
      }),
    ]);
  });
});
