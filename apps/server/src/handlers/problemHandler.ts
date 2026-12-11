import type { ProblemDetail, ProblemLoadedPayload } from "@codeshare/shared";
import {
  HINT_LIMIT_BY_DIFFICULTY,
  problemImportSchema,
  problemSelectSchema,
  SocketEvents,
} from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type * as Y from "yjs";
import { dependencyErrorLogFields } from "../lib/dependencyError.js";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import { isOperationLimitExceededError, type OperationLimiter } from "../lib/operationLimiter.js";
import { globalCounters } from "../lib/rateLimitCounters.js";
import { createHandlerSession } from "../lib/sessionFactory.js";
import { validatePayloadOrReject } from "../lib/validation.js";
import type { Room } from "../models/Room.js";
import { problemService } from "../services/ProblemService.js";
import { scraperService } from "../services/ScraperService.js";
import type { GenerationContext } from "../services/TestCaseGeneratorService.js";

interface RoomLookup {
  getRoom(roomCode: string): Room | undefined;
}

interface ProblemHandlerDeps {
  ipRateLimiter: RateLimitConsumer;
  importsPerHour: number;
  enableProblemImport: boolean;
  importsDailyLimit: number;
  importProblem?: (url: string) => Promise<{ id: string; sourceUrl: string | null }>;
  generateTestCases?: (ctx: GenerationContext) => Promise<void>;
  importLimiter?: OperationLimiter;
}

interface ProblemSession {
  io: Server;
  socket: Socket;
  logger: Logger;
  room: Room;
  roomCode: string;
  getDoc: (roomCode: string) => Y.Doc | undefined;
  deps: ProblemHandlerDeps;
}

interface ProblemImportRejection {
  reason: string;
  message: string;
  retryAfterSeconds?: number;
  extra?: Record<string, unknown>;
  level?: "info" | "warn";
}

function createSession(
  io: Server,
  socket: Socket,
  logger: Logger,
  roomLookup: RoomLookup,
  getDoc: (roomCode: string) => Y.Doc | undefined,
  deps: ProblemHandlerDeps,
): ProblemSession | null {
  return createHandlerSession(socket, io, logger, roomLookup, () => ({
    io,
    socket,
    logger,
    getDoc,
    deps,
  }));
}

function emitProblemLoadError(session: ProblemSession, message: string): void {
  emitMessageEvent({ socket: session.socket }, SocketEvents.PROBLEM_ERROR, message);
}

function emitImportStatusToSender(
  socket: Socket,
  payload: { status: "failed"; message: string; retryAfterSeconds?: number },
): void {
  socket.emit(SocketEvents.PROBLEM_IMPORT_STATUS, payload);
}

function emitImportStatusToRoom(
  session: ProblemSession,
  payload: { status: "scraping" | "saved" | "failed"; message?: string },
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

function loadProblemIntoRoom(
  session: ProblemSession,
  detail: ProblemDetail,
): { allowed: boolean; reason?: string } {
  // Same tick as the switch: a run or hint may have started during the lookup or import.
  const check = session.room.canSwitchProblem();
  if (!check.allowed) {
    session.logger.info({
      event: "problem_switch_rejected",
      ...handlerLogContext(session.roomCode, session.socket),
      problem_id: detail.id,
      reason: check.reason,
    });
    return check;
  }

  session.room.switchProblem(detail.id, HINT_LIMIT_BY_DIFFICULTY[detail.difficulty]);

  const boilerplateText = detail.boilerplate?.template ?? "";
  const doc = session.getDoc(session.roomCode);
  if (doc) {
    const ytext = doc.getText("monaco");
    doc.transact(() => {
      ytext.delete(0, ytext.length);
      if (boilerplateText) {
        ytext.insert(0, boilerplateText);
      }
    });
  }

  const payload: ProblemLoadedPayload = {
    problem: detail,
    visibleTestCases: detail.visibleTestCases,
    boilerplate: boilerplateText,
    parameterNames: detail.boilerplate?.parameterNames ?? [],
  };

  session.io.to(session.roomCode).emit(SocketEvents.PROBLEM_LOADED, payload);
  return check;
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
      onReject: (message) => emitProblemLoadError(session, message),
    },
  );
  if (!parsed) {
    return;
  }
  const { problemId } = parsed;

  try {
    const detail = await problemService.getById(problemId);
    if (!detail) {
      emitProblemLoadError(session, "Problem not found.");
      return;
    }

    const switched = loadProblemIntoRoom(session, detail);
    if (!switched.allowed) {
      emitProblemLoadError(session, switched.reason ?? "Cannot switch problems right now.");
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
    emitProblemLoadError(session, "Failed to load problem. Please try again.");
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
      message: "Problem import is unavailable right now. Try again shortly.",
    });
    return null;
  }
  if (!importCheck.allowed) {
    logProblemImportRejection(session, {
      reason: "rate_limited",
      message: `Too many import attempts. Try again in ${importCheck.retryAfterSeconds}s.`,
      retryAfterSeconds: importCheck.retryAfterSeconds,
      extra: {
        client_ip: clientIp,
        retry_after_seconds: importCheck.retryAfterSeconds,
      },
      level: "warn",
    });
    emitImportStatusToSender(session.socket, {
      status: "failed",
      message: `Too many import attempts. Try again in ${importCheck.retryAfterSeconds}s.`,
      retryAfterSeconds: importCheck.retryAfterSeconds,
    });
    return null;
  }

  if (session.room.importsUsed >= session.room.importLimit) {
    logProblemImportRejection(session, {
      reason: "room_import_limit_reached",
      message: `Session import limit reached (${session.room.importLimit}/${session.room.importLimit}).`,
      extra: {
        import_limit: session.room.importLimit,
      },
    });
    emitImportStatusToSender(session.socket, {
      status: "failed",
      message: `Session import limit reached (${session.room.importLimit}/${session.room.importLimit}).`,
    });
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
      message: "Problem import is unavailable right now. Try again shortly.",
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

async function handleProblemImport(session: ProblemSession, data: unknown): Promise<void> {
  const parsed = await validateProblemImport(session, data);
  if (!parsed) {
    return;
  }

  emitImportStatusToRoom(session, { status: "scraping" });

  const importStart = Date.now();
  session.logger.info(
    {
      event: "problem_import_started",
      ...handlerLogContext(session.roomCode, session.socket),
      source_url: parsed.leetcodeUrl,
    },
    "Problem import started",
  );

  try {
    const importedProblem = await runImportOperation(session, async () => {
      if (!(await reserveImportQuota(session))) {
        return null;
      }
      return session.deps.importProblem
        ? session.deps.importProblem(parsed.leetcodeUrl)
        : scraperService.importFromUrl(parsed.leetcodeUrl);
    });
    if (!importedProblem) {
      return;
    }

    const detail = await problemService.getById(importedProblem.id);

    if (!detail) {
      throw new Error("Imported problem could not be loaded.");
    }

    const switched = loadProblemIntoRoom(session, detail);
    if (!switched.allowed) {
      emitImportStatusToRoom(session, {
        status: "failed",
        message: switched.reason ?? "Cannot switch problems right now.",
      });
      return;
    }
    session.room.importsUsed += 1;
    emitImportStatusToRoom(session, { status: "saved" });

    session.logger.info(
      {
        event: "problem_import_completed",
        ...handlerLogContext(session.roomCode, session.socket),
        problem_id: importedProblem.id,
        source_url: importedProblem.sourceUrl,
        duration_ms: Date.now() - importStart,
      },
      "Problem imported for room",
    );

    startBackgroundTestCaseGeneration(session, detail);
  } catch (err) {
    if (isOperationLimitExceededError(err)) {
      logProblemImportRejection(session, {
        reason: "server_capacity_reached",
        message: `Import service is busy. Try again in ${err.retryAfterSeconds}s.`,
        retryAfterSeconds: err.retryAfterSeconds,
        extra: {
          operation: err.operation,
          retry_after_seconds: err.retryAfterSeconds,
        },
        level: "warn",
      });
      emitImportStatusToSender(session.socket, {
        status: "failed",
        message: `Import service is busy. Try again in ${err.retryAfterSeconds}s.`,
        retryAfterSeconds: err.retryAfterSeconds,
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
    });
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
  roomLookup: RoomLookup,
  getDoc: (roomCode: string) => Y.Doc | undefined,
  deps: ProblemHandlerDeps,
): void {
  socket.on(SocketEvents.PROBLEM_SELECT, async (data: unknown) => {
    const session = createSession(io, socket, logger, roomLookup, getDoc, deps);
    if (!session) {
      return;
    }

    await handleProblemSelect(session, data);
  });

  socket.on(SocketEvents.PROBLEM_IMPORT, async (data: unknown) => {
    const session = createSession(io, socket, logger, roomLookup, getDoc, deps);
    if (!session) {
      return;
    }

    await handleProblemImport(session, data);
  });
}
