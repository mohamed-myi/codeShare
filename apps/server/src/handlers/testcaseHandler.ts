import type { BoilerplateTemplate, CustomTestCase, TestCaseAddedPayload } from "@codeshare/shared";
import { ROOM_LIMITS, SocketEvents, testcaseAddSchema } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { createStoreHandlerSession, type StoreHandlerSession } from "../lib/sessionFactory.js";
import { type Committed, committed, withStateVersion } from "../lib/stateVersion.js";
import { validatePayloadOrReject } from "../lib/validation.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import type { InterviewerEvents } from "./interviewerHandler.js";

const ADD_FAILED = "Failed to add test case. Please try again.";

type GetBoilerplate = (problemId: string, language: string) => Promise<BoilerplateTemplate | null>;

interface TestcaseContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  interviewers?: InterviewerEvents;
}

type TestcaseSession = StoreHandlerSession<TestcaseContext>;

type AddAttempt =
  | { ok: true; customCount: number }
  | { ok: false; reason: "problem_changed" }
  | { ok: false; reason: "custom_limit_reached"; customCount: number; customLimit: number };

function emitTestcaseError(socket: Socket, message: string): void {
  emitMessageEvent({ socket }, SocketEvents.TESTCASE_ERROR, message);
}

function limitMessage(customLimit: number): string {
  return `Custom test case limit reached (${customLimit}).`;
}

/** Mutator: adds the case only to the problem it was checked against, and only under the cap. */
function addCustomTestCase(
  room: Room,
  options: { problemId: string; testCase: CustomTestCase },
): AddAttempt {
  if (room.problemId !== options.problemId) {
    return { ok: false, reason: "problem_changed" };
  }
  if (room.customTestCases.length >= room.customTestCaseLimit) {
    return {
      ok: false,
      reason: "custom_limit_reached",
      customCount: room.customTestCases.length,
      customLimit: room.customTestCaseLimit,
    };
  }
  room.customTestCases.push(structuredClone(options.testCase));
  room.lastActivityAt = new Date();
  return { ok: true, customCount: room.customTestCases.length };
}

async function openSession(context: TestcaseContext, store: RoomStore) {
  try {
    return await createStoreHandlerSession({
      socket: context.socket,
      store,
      buildContext: () => context,
    });
  } catch (err) {
    context.logger.error(
      {
        event: "testcase_add_failed",
        err,
        ...handlerLogContext(context.socket.data.roomCode as string | undefined, context.socket),
      },
      "Failed to read the room for a test case",
    );
    emitTestcaseError(context.socket, ADD_FAILED);
    return null;
  }
}

function rejectAtLimit(
  session: TestcaseSession,
  counts: { customCount: number; customLimit: number },
): void {
  session.logger.info({
    event: "testcase_add_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    custom_count: counts.customCount,
    custom_limit: counts.customLimit,
    reason: "custom_limit_reached",
  });
  emitTestcaseError(session.socket, limitMessage(counts.customLimit));
}

/** Checks the request against the snapshot. Returns the test case to add, or null after rejecting. */
function validateRequest(session: TestcaseSession, data: unknown): CustomTestCase | null {
  const { room, roomCode, socket, logger } = session;
  if (!room.problemId) {
    logger.info({
      event: "testcase_add_rejected",
      ...handlerLogContext(roomCode, socket),
      reason: "problem_not_selected",
    });
    emitTestcaseError(socket, "Select a problem before adding test cases.");
    return null;
  }

  const parsed = validatePayloadOrReject(socket, logger, testcaseAddSchema, data, {
    roomCode,
    eventType: "testcase_add",
    invalidMessage: "Invalid test case payload.",
    onReject: (message) => emitTestcaseError(socket, message),
  });
  if (!parsed) {
    return null;
  }

  // Fails fast on the snapshot. The add mutator checks the cap again.
  if (room.customTestCases.length >= room.customTestCaseLimit) {
    rejectAtLimit(session, {
      customCount: room.customTestCases.length,
      customLimit: room.customTestCaseLimit,
    });
    return null;
  }

  const payloadSize = Buffer.byteLength(JSON.stringify(parsed), "utf8");
  if (payloadSize > ROOM_LIMITS.MAX_TEST_CASE_BYTES) {
    logger.warn({
      event: "testcase_add_rejected",
      ...handlerLogContext(roomCode, socket),
      payload_size_bytes: payloadSize,
      max_payload_bytes: ROOM_LIMITS.MAX_TEST_CASE_BYTES,
      reason: "payload_too_large",
    });
    emitTestcaseError(
      socket,
      `Test case exceeds maximum size (${ROOM_LIMITS.MAX_TEST_CASE_BYTES / 1024}KB).`,
    );
    return null;
  }

  return { input: parsed.input, expectedOutput: parsed.expectedOutput };
}

function matchesParameters(
  session: TestcaseSession,
  testCase: CustomTestCase,
  boilerplate: BoilerplateTemplate | null,
): boolean {
  if (!boilerplate) {
    return true;
  }
  const inputKeys = Object.keys(testCase.input).sort();
  const paramKeys = [...boilerplate.parameterNames].sort();
  if (inputKeys.length === paramKeys.length && inputKeys.every((k, i) => k === paramKeys[i])) {
    return true;
  }

  emitTestcaseError(
    session.socket,
    `Input keys must match parameter names: [${boilerplate.parameterNames.join(", ")}].`,
  );
  session.logger.warn({
    event: "testcase_add_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    reason: "parameter_mismatch",
  });
  return false;
}

function answerAdd(
  session: TestcaseSession,
  testCase: CustomTestCase,
  added: Committed<AddAttempt>,
): void {
  const { roomCode, socket, logger } = session;
  const attempt = added.value;
  if (attempt.ok) {
    const payload: TestCaseAddedPayload = { testCase };
    session.io
      .to(roomCode)
      .emit(SocketEvents.TESTCASE_ADDED, withStateVersion(payload, added.stateVersion));
    if (session.room.interviewerEnabled) {
      void session.interviewers?.send(roomCode, { type: "custom_test_added", testCase });
    }
    logger.info(
      {
        event: "testcase_added",
        ...handlerLogContext(roomCode, socket),
        custom_count: attempt.customCount,
      },
      "Custom test case added",
    );
    return;
  }
  if (attempt.reason === "custom_limit_reached") {
    rejectAtLimit(session, attempt);
    return;
  }
  logger.info({
    event: "testcase_add_rejected",
    ...handlerLogContext(roomCode, socket),
    reason: "problem_changed",
  });
  emitTestcaseError(socket, "The problem changed. Add the test case again.");
}

async function handleTestcaseAdd(
  session: TestcaseSession,
  options: { data: unknown; getBoilerplate: GetBoilerplate },
): Promise<void> {
  const testCase = validateRequest(session, options.data);
  const problemId = session.room.problemId;
  if (!testCase || !problemId) {
    return;
  }

  try {
    const boilerplate = await options.getBoilerplate(problemId, session.room.language);
    if (!matchesParameters(session, testCase, boilerplate)) {
      return;
    }

    const added = await session.updateRoom(
      committed((room) => addCustomTestCase(room, { problemId, testCase })),
    );
    if (!added) {
      emitTestcaseError(session.socket, "Room not found.");
      return;
    }
    answerAdd(session, testCase, added);
  } catch (err) {
    session.logger.error(
      {
        event: "testcase_add_failed",
        err,
        ...handlerLogContext(session.roomCode, session.socket),
      },
      "Failed to add test case",
    );
    emitTestcaseError(session.socket, ADD_FAILED);
  }
}

export function registerTestcaseHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  roomStore: RoomStore,
  getBoilerplate: GetBoilerplate,
  interviewers?: InterviewerEvents,
): void {
  socket.on(SocketEvents.TESTCASE_ADD, async (data: unknown) => {
    const session = await openSession({ io, socket, logger, interviewers }, roomStore);
    if (!session) {
      return;
    }

    await handleTestcaseAdd(session, { data, getBoilerplate });
  });
}
