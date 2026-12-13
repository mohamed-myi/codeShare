import type { ImportStatusPayload, ProblemDetail, ProblemLoadedPayload } from "@codeshare/shared";
import {
  formatRetryAfter,
  HINT_LIMIT_BY_DIFFICULTY,
  problemImportSchema,
  problemSelectSchema,
  SocketEvents,
} from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type { DeadlineScheduler } from "../lib/deadlines/deadline.js";
import { dependencyErrorLogFields } from "../lib/dependencyError.js";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import { isOperationLimitExceededError, type OperationLimiter } from "../lib/operationLimiter.js";
import { toPublicProblemDetail } from "../lib/publicProblem.js";
import { globalCounters } from "../lib/rateLimitCounters.js";
import { createStoreHandlerSession, type StoreHandlerSession } from "../lib/sessionFactory.js";
import { type Committed, committed, emitVersioned } from "../lib/stateVersion.js";
import { validatePayloadOrReject } from "../lib/validation.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import { problemService } from "../services/ProblemService.js";
import { scraperService } from "../services/ScraperService.js";
import type { GenerationContext } from "../services/TestCaseGeneratorService.js";
import type { RoomDocs } from "../ws/roomDocs.js";
import { cancelDeadline } from "./deadlineContext.js";
import {
  broadcastRoomState,
  markEditorResetPending,
  resetCodeDocument,
} from "./editorResetHandler.js";
import { consentKey } from "./hintConsentExpiry.js";

type CodeDocs = Pick<RoomDocs, "replaceText">;

const ROOM_NOT_FOUND = "Room not found.";
const SWITCH_BLOCKED = "Cannot switch problems right now.";
const IMPORT_UNAVAILABLE = "Problem import is unavailable right now. Try again shortly.";

interface ProblemHandlerDeps {
  ipRateLimiter: RateLimitConsumer;
  importsPerHour: number;
  enableProblemImport: boolean;
  importsDailyLimit: number;
  importProblem?: (url: string) => Promise<{ id: string; sourceUrl: string | null }>;
  generateTestCases?: (ctx: GenerationContext) => Promise<void>;
  importLimiter?: OperationLimiter;
  deadlines: DeadlineScheduler;
}

interface ProblemContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  roomDocs: CodeDocs;
  store: RoomStore;
  deps: ProblemHandlerDeps;
}

type ProblemSession = StoreHandlerSession<ProblemContext>;

// The switch clears a pending hint request, whose timeout then has nothing to do.
type SwitchCheck =
  | {
      allowed: true;
      wasEditorResetPending: boolean;
      clearedRequestId: string | null;
      // The picker's name from the room. Null when they are no longer in it.
      pickedBy: string | null;
      isSwitch: boolean;
      // This pick started the interview timer, so the room needs the new state.
      startedTimer: boolean;
    }
  | { allowed: false; reason: string };

type SlotCheck =
  | { allowed: true }
  | { allowed: false; reason: "room_import_limit_reached" | "switch_blocked"; message: string };

interface ImportProgress {
  scrapeStarted: boolean;
}

type SwitchResult =
  | { status: "switched"; stateVersion: number }
  | { status: "rejected"; reason: string; stateVersion: number }
  | { status: "room_gone" };

interface ImportedProblem {
  id: string;
  sourceUrl: string | null;
}

interface ProblemImportRejection {
  reason: string;
  message: string;
  retryAfterSeconds?: number;
  extra?: Record<string, unknown>;
  level?: "info" | "warn";
}

interface OpenSessionOptions {
  context: ProblemContext;
  eventType: "problem_select" | "problem_import";
  onReadFailed: () => void;
}

async function openSession(options: OpenSessionOptions): Promise<ProblemSession | null> {
  const { context } = options;
  try {
    return await createStoreHandlerSession({
      socket: context.socket,
      store: context.store,
      buildContext: () => context,
    });
  } catch (err) {
    context.logger.error(
      {
        event: "problem_room_read_failed",
        err,
        ...handlerLogContext(context.socket.data.roomCode as string | undefined, context.socket),
        event_type: options.eventType,
      },
      "Failed to read the room for a problem change",
    );
    options.onReadFailed();
    return null;
  }
}

function emitProblemLoadError(socket: Socket, message: string): void {
  emitMessageEvent({ socket }, SocketEvents.PROBLEM_ERROR, message);
}

function emitImportStatusToSender(
  socket: Socket,
  payload: { status: "failed"; message: string; retryAfterSeconds?: number; stateVersion?: number },
): void {
  socket.emit(SocketEvents.PROBLEM_IMPORT_STATUS, payload);
}

// The version is required so a status sent after a commit can't leave it out by mistake.
function emitImportStatusToRoom(
  session: ProblemSession,
  payload: ImportStatusPayload & { stateVersion: number | undefined },
): void {
  session.io.to(session.roomCode).emit(SocketEvents.PROBLEM_IMPORT_STATUS, payload);
}

function logProblemImportRejection(
  session: ProblemSession,
  rejection: ProblemImportRejection,
): void {
  const payload = {
    event: "problem_import_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    ...rejection.extra,
    reason: rejection.reason,
  };

  if (rejection.level === "warn") {
    session.logger.warn(payload);
    return;
  }

  session.logger.info(payload);
}

/** Mutator: checks and switches in one step, so a run or hint can't start in between. */
function switchProblem(room: Room, detail: ProblemDetail, pickerId: string | null): SwitchCheck {
  const check = room.canSwitchProblem();
  if (!check.allowed) {
    return { allowed: false, reason: check.reason ?? SWITCH_BLOCKED };
  }
  const wasEditorResetPending = room.isEditorResetPending;
  const clearedRequestId = room.pendingHintRequest?.requestId ?? null;
  // By user id, so a picker who reconnected on a new socket during an import is still found.
  const pickedBy = room.users.find((user) => user.id === pickerId)?.displayName ?? null;
  const isSwitch = room.problemId !== null;
  const wasTimerStopped = room.interviewStartedAt === null;
  room.switchProblem(detail.id, HINT_LIMIT_BY_DIFFICULTY[detail.difficulty]);
  const startedTimer = wasTimerStopped && room.interviewStartedAt !== null;
  return {
    allowed: true,
    wasEditorResetPending,
    clearedRequestId,
    pickedBy,
    isSwitch,
    startedTimer,
  };
}

function importLimitMessage(importLimit: number): string {
  return `Session import limit reached (${importLimit}/${importLimit}).`;
}

/** Mutator: takes 1 room import slot, only while the room could switch problems. */
function takeImportSlot(room: Room): SlotCheck {
  if (room.importsUsed >= room.importLimit) {
    return {
      allowed: false,
      reason: "room_import_limit_reached",
      message: importLimitMessage(room.importLimit),
    };
  }
  const check = room.canSwitchProblem();
  if (!check.allowed) {
    return { allowed: false, reason: "switch_blocked", message: check.reason ?? SWITCH_BLOCKED };
  }
  room.importsUsed += 1;
  return { allowed: true };
}

/** Mutator: gives back a slot whose import never reached the scrape. */
function returnImportSlot(room: Room): void {
  room.importsUsed = Math.max(0, room.importsUsed - 1);
}

async function loadProblemIntoRoom(
  session: ProblemSession,
  detail: ProblemDetail,
): Promise<SwitchResult> {
  // The session's snapshot is from when the request arrived, before any import scrape.
  const pickerId = session.room.findBySocketId(session.socket.id)?.id ?? null;
  const switched = await session.updateRoom(
    committed((room) => switchProblem(room, detail, pickerId)),
  );
  const check = switched?.value;
  if (!switched || !check) {
    return { status: "room_gone" };
  }
  if (!check.allowed) {
    session.logger.info({
      event: "problem_switch_rejected",
      ...handlerLogContext(session.roomCode, session.socket),
      problem_id: detail.id,
      reason: check.reason,
    });
    return { status: "rejected", reason: check.reason, stateVersion: switched.stateVersion };
  }
  if (check.clearedRequestId) {
    void cancelDeadline(
      { deadlines: session.deps.deadlines, logger: session.logger },
      consentKey(session.roomCode, check.clearedRequestId),
      handlerLogContext(session.roomCode, session.socket),
    );
  }

  const boilerplateText = detail.boilerplate?.template ?? "";
  // The switch is already committed, so the load goes out even if the reset failed.
  const isEditorReset = await resetCodeDocument(session, detail);
  const payload: ProblemLoadedPayload = {
    problem: toPublicProblemDetail(detail),
    visibleTestCases: detail.visibleTestCases,
    boilerplate: boilerplateText,
    parameterNames: detail.boilerplate?.parameterNames ?? [],
    // Only a real pick carries these, so a join or reconnect never reads as one. All 3 or none.
    ...(check.pickedBy === null
      ? {}
      : { pickedBy: check.pickedBy, isSwitch: check.isSwitch, isEditorReset }),
  };
  emitVersioned(session.io.to(session.roomCode), SocketEvents.PROBLEM_LOADED, {
    ...payload,
    stateVersion: switched.stateVersion,
  });
  if (!isEditorReset) {
    await markEditorResetPending(session, detail.id);
  }
  // The timer start must reach open clients even when the mark above sent nothing.
  if (check.startedTimer || (isEditorReset && check.wasEditorResetPending)) {
    await broadcastRoomState(session);
  }
  return { status: "switched", stateVersion: switched.stateVersion };
}

async function handleProblemSelect(session: ProblemSession, data: unknown): Promise<void> {
  const parsed = validatePayloadOrReject(
    session.socket,
    session.logger,
    problemSelectSchema,
    data,
    {
      roomCode: session.roomCode,
      eventType: "problem_select",
      invalidMessage: "Invalid problem selection payload.",
      onReject: (message) => emitProblemLoadError(session.socket, message),
    },
  );
  if (!parsed) {
    return;
  }
  const { problemId } = parsed;

  try {
    const detail = await problemService.getById(problemId);
    if (!detail) {
      emitProblemLoadError(session.socket, "Problem not found.");
      return;
    }

    const switched = await loadProblemIntoRoom(session, detail);
    if (switched.status !== "switched") {
      emitProblemLoadError(
        session.socket,
        switched.status === "rejected" ? switched.reason : ROOM_NOT_FOUND,
      );
      return;
    }
    session.logger.info(
      {
        event: "problem_loaded",
        ...handlerLogContext(session.roomCode, session.socket),
        problem_id: problemId,
      },
      "Problem loaded for room",
    );
  } catch (err) {
    session.logger.error(
      {
        event: "problem_load_failed",
        err,
        ...handlerLogContext(session.roomCode, session.socket),
        problem_id: problemId,
      },
      "Failed to load problem",
    );
    emitProblemLoadError(session.socket, "Failed to load problem. Please try again.");
  }
}

async function validateProblemImport(
  session: ProblemSession,
  data: unknown,
): Promise<{ leetcodeUrl: string } | null> {
  if (!session.deps.enableProblemImport) {
    logProblemImportRejection(session, {
      reason: "feature_disabled",
      message: "Problem import is disabled.",
    });
    emitImportStatusToSender(session.socket, {
      status: "failed",
      message: "Problem import is disabled.",
    });
    return null;
  }

  const parsed = validatePayloadOrReject(
    session.socket,
    session.logger,
    problemImportSchema,
    data,
    {
      roomCode: session.roomCode,
      eventType: "problem_import",
      invalidMessage: "Invalid problem import payload.",
      onReject: (message) =>
        emitImportStatusToSender(session.socket, {
          status: "failed",
          message,
        }),
    },
  );
  if (!parsed) {
    return null;
  }

  const clientIp = getClientIp(session.socket);
  const importCheck = await checkRateLimit({
    limiter: session.deps.ipRateLimiter,
    bucket: "problem-import",
    key: clientIp,
    limit: session.deps.importsPerHour,
    windowMs: 60 * 60 * 1000,
    logger: session.logger,
    logContext: handlerLogContext(session.roomCode, session.socket),
  });
  if (!importCheck) {
    emitImportStatusToSender(session.socket, {
      status: "failed",
      message: IMPORT_UNAVAILABLE,
    });
    return null;
  }
  if (!importCheck.allowed) {
    logProblemImportRejection(session, {
      reason: "rate_limited",
      message: `Too many import attempts. ${formatRetryAfter(importCheck.retryAfterSeconds)}`,
      retryAfterSeconds: importCheck.retryAfterSeconds,
      extra: {
        client_ip: clientIp,
        retry_after_seconds: importCheck.retryAfterSeconds,
      },
      level: "warn",
    });
    emitImportStatusToSender(session.socket, {
      status: "failed",
      message: `Too many import attempts. ${formatRetryAfter(importCheck.retryAfterSeconds)}`,
      retryAfterSeconds: importCheck.retryAfterSeconds,
    });
    return null;
  }

  // Fails fast on the snapshot. The slot mutator checks the limit again before counting.
  if (session.room.importsUsed >= session.room.importLimit) {
    const message = importLimitMessage(session.room.importLimit);
    logProblemImportRejection(session, {
      reason: "room_import_limit_reached",
      message,
      extra: {
        import_limit: session.room.importLimit,
      },
    });
    emitImportStatusToSender(session.socket, { status: "failed", message });
    return null;
  }

  return (await isDailyImportAllowed(session)) ? parsed : null;
}

/** Checks the daily import counter; sends a failed status and returns false when it can't import. */
async function isDailyImportAllowed(session: ProblemSession): Promise<boolean> {
  let canImport: boolean;
  try {
    canImport = await globalCounters.canImport(session.deps.importsDailyLimit);
  } catch (error) {
    session.logger.error(
      {
        event: "daily_limit_check_failed",
        counter: "imports",
        ...handlerLogContext(session.roomCode, session.socket),
        err: error,
      },
      "Daily import check failed; rejecting the import",
    );
    emitImportStatusToSender(session.socket, {
      status: "failed",
      message: IMPORT_UNAVAILABLE,
    });
    return false;
  }
  if (canImport) {
    return true;
  }

  logProblemImportRejection(session, {
    reason: "daily_import_limit_reached",
    message: "Daily import limit reached. Please try again tomorrow.",
    extra: {
      daily_limit: session.deps.importsDailyLimit,
    },
    level: "warn",
  });
  emitImportStatusToSender(session.socket, {
    status: "failed",
    message: "Daily import limit reached. Please try again tomorrow.",
  });
  return false;
}

/**
 * Takes a room import slot before any quota or scrape. The switch mutator checks again.
 * Returns the version of the commit that took it, or null when none was taken.
 */
async function reserveImportSlot(session: ProblemSession): Promise<number | null> {
  let reserved: Committed<SlotCheck> | undefined;
  try {
    reserved = await session.updateRoom(committed(takeImportSlot));
  } catch (err) {
    session.logger.error(
      { event: "import_slot_failed", err, ...handlerLogContext(session.roomCode, session.socket) },
      "Failed to reserve a room import slot",
    );
    emitImportStatusToSender(session.socket, { status: "failed", message: IMPORT_UNAVAILABLE });
    return null;
  }
  if (!reserved) {
    emitImportStatusToSender(session.socket, { status: "failed", message: ROOM_NOT_FOUND });
    return null;
  }
  const check = reserved.value;
  if (check.allowed) {
    return reserved.stateVersion;
  }
  logProblemImportRejection(session, { reason: check.reason, message: check.message });
  emitImportStatusToSender(session.socket, {
    status: "failed",
    message: check.message,
    stateVersion: reserved.stateVersion,
  });
  return null;
}

/** Gives back the room slot only when no outside work started. Returns the release's version. */
async function releaseUnusedImportSlot(
  session: ProblemSession,
  progress: ImportProgress,
): Promise<number | undefined> {
  if (progress.scrapeStarted) {
    return undefined;
  }
  try {
    const released = await session.updateRoom(committed(returnImportSlot));
    return released?.stateVersion;
  } catch (err) {
    session.logger.error(
      {
        event: "import_slot_release_failed",
        err,
        ...handlerLogContext(session.roomCode, session.socket),
      },
      "Failed to give back a room import slot",
    );
    return undefined;
  }
}

async function reserveImportQuota(session: ProblemSession): Promise<boolean> {
  if (await globalCounters.reserveImport(session.deps.importsDailyLimit)) {
    return true;
  }

  logProblemImportRejection(session, {
    reason: "daily_import_limit_reached",
    message: "Daily import limit reached. Please try again tomorrow.",
    extra: {
      daily_limit: session.deps.importsDailyLimit,
    },
    level: "warn",
  });
  emitImportStatusToSender(session.socket, {
    status: "failed",
    message: "Daily import limit reached. Please try again tomorrow.",
  });
  return false;
}

/** Reserves the daily quota, then imports. Returns null when the quota is used up. */
async function importWithQuota(
  session: ProblemSession,
  options: { leetcodeUrl: string; progress: ImportProgress },
): Promise<ImportedProblem | null> {
  if (!(await reserveImportQuota(session))) {
    return null;
  }
  options.progress.scrapeStarted = true;
  const imported = session.deps.importProblem
    ? await session.deps.importProblem(options.leetcodeUrl)
    : await scraperService.importFromUrl(options.leetcodeUrl);
  return { id: imported.id, sourceUrl: imported.sourceUrl };
}

function startBackgroundTestCaseGeneration(session: ProblemSession, detail: ProblemDetail): void {
  if (!session.deps.generateTestCases || !detail.boilerplate) {
    return;
  }

  session.deps
    .generateTestCases({
      problemId: detail.id,
      title: detail.title,
      description: detail.description,
      constraints: detail.constraints,
      parameterNames: detail.boilerplate.parameterNames,
      methodName: detail.boilerplate.methodName,
      visibleTestCases: detail.visibleTestCases.map((testCase) => ({
        input: testCase.input,
        expectedOutput: testCase.expectedOutput,
      })),
    })
    .catch((err) => {
      session.logger.error(
        {
          event: "test_case_generation_failed",
          err,
          problem_id: detail.id,
        },
        "Background test case generation failed",
      );
    });
}

/** Answers an import whose switch didn't happen. Its quota and slot stay used: the scrape ran. */
function rejectImportedSwitch(
  session: ProblemSession,
  switched: Exclude<SwitchResult, { status: "switched" }>,
): void {
  if (switched.status === "room_gone") {
    emitImportStatusToSender(session.socket, { status: "failed", message: ROOM_NOT_FOUND });
    return;
  }
  emitImportStatusToRoom(session, {
    status: "failed",
    message: switched.reason,
    stateVersion: switched.stateVersion,
  });
}

async function switchToImport(
  session: ProblemSession,
  detail: ProblemDetail,
): Promise<SwitchResult | null> {
  try {
    return await loadProblemIntoRoom(session, detail);
  } catch (err) {
    session.logger.error(
      {
        event: "problem_switch_failed",
        err,
        ...handlerLogContext(session.roomCode, session.socket),
        problem_id: detail.id,
      },
      "Failed to switch to the imported problem",
    );
    emitImportStatusToRoom(session, {
      status: "failed",
      message: "Failed to load the imported problem. Please try again.",
      stateVersion: undefined,
    });
    return null;
  }
}

async function loadImportedProblem(
  session: ProblemSession,
  imported: ImportedProblem,
  importStart: number,
): Promise<void> {
  const detail = await problemService.getById(imported.id);
  if (!detail) {
    throw new Error("Imported problem could not be loaded.");
  }

  const switched = await switchToImport(session, detail);
  if (!switched) {
    return;
  }
  if (switched.status !== "switched") {
    rejectImportedSwitch(session, switched);
    return;
  }
  emitImportStatusToRoom(session, { status: "saved", stateVersion: switched.stateVersion });

  session.logger.info(
    {
      event: "problem_import_completed",
      ...handlerLogContext(session.roomCode, session.socket),
      problem_id: imported.id,
      source_url: imported.sourceUrl,
      duration_ms: Date.now() - importStart,
    },
    "Problem imported for room",
  );

  startBackgroundTestCaseGeneration(session, detail);
}

function handleImportError(
  session: ProblemSession,
  err: unknown,
  stateVersion: number | undefined,
): void {
  if (isOperationLimitExceededError(err)) {
    logProblemImportRejection(session, {
      reason: "server_capacity_reached",
      message: `Import service is busy. ${formatRetryAfter(err.retryAfterSeconds)}`,
      retryAfterSeconds: err.retryAfterSeconds,
      extra: {
        operation: err.operation,
        retry_after_seconds: err.retryAfterSeconds,
      },
      level: "warn",
    });
    emitImportStatusToSender(session.socket, {
      status: "failed",
      message: `Import service is busy. ${formatRetryAfter(err.retryAfterSeconds)}`,
      retryAfterSeconds: err.retryAfterSeconds,
      stateVersion,
    });
    return;
  }

  session.logger.error(
    {
      event: "problem_import_failed",
      err,
      ...handlerLogContext(session.roomCode, session.socket),
      ...dependencyErrorLogFields(err),
    },
    "Failed to import problem",
  );
  emitImportStatusToRoom(session, {
    status: "failed",
    message: err instanceof Error ? err.message : "Failed to import problem.",
    stateVersion,
  });
}

async function handleProblemImport(session: ProblemSession, data: unknown): Promise<void> {
  const parsed = await validateProblemImport(session, data);
  const slotVersion = parsed ? await reserveImportSlot(session) : null;
  if (!parsed || slotVersion === null) {
    return;
  }

  emitImportStatusToRoom(session, { status: "scraping", stateVersion: slotVersion });

  const importStart = Date.now();
  session.logger.info(
    {
      event: "problem_import_started",
      ...handlerLogContext(session.roomCode, session.socket),
      source_url: parsed.leetcodeUrl,
    },
    "Problem import started",
  );

  const progress: ImportProgress = { scrapeStarted: false };
  try {
    const imported = await runImportOperation(session, () =>
      importWithQuota(session, { leetcodeUrl: parsed.leetcodeUrl, progress }),
    );
    if (!imported) {
      await releaseUnusedImportSlot(session, progress);
      return;
    }
    await loadImportedProblem(session, imported, importStart);
  } catch (err) {
    const releasedVersion = await releaseUnusedImportSlot(session, progress);
    handleImportError(session, err, releasedVersion);
  }
}

async function runImportOperation<T>(
  session: ProblemSession,
  operation: () => Promise<T>,
): Promise<T> {
  if (!session.deps.importLimiter) {
    return operation();
  }
  return session.deps.importLimiter.run(operation);
}

export function registerProblemHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  roomStore: RoomStore,
  roomDocs: CodeDocs,
  deps: ProblemHandlerDeps,
): void {
  const context: ProblemContext = { io, socket, logger, roomDocs, store: roomStore, deps };

  socket.on(SocketEvents.PROBLEM_SELECT, async (data: unknown) => {
    const session = await openSession({
      context,
      eventType: "problem_select",
      onReadFailed: () => emitProblemLoadError(socket, "Failed to load problem. Please try again."),
    });
    if (!session) {
      return;
    }

    await handleProblemSelect(session, data);
  });

  socket.on(SocketEvents.PROBLEM_IMPORT, async (data: unknown) => {
    const session = await openSession({
      context,
      eventType: "problem_import",
      onReadFailed: () =>
        emitImportStatusToSender(socket, {
          status: "failed",
          message: IMPORT_UNAVAILABLE,
        }),
    });
    if (!session) {
      return;
    }

    await handleProblemImport(session, data);
  });
}
