import type { Hint, HintDonePayload, HintPendingPayload, Problem } from "@codeshare/shared";
import { SocketEvents, TIMEOUTS } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type * as Y from "yjs";
import { dependencyErrorLogFields } from "../lib/dependencyError.js";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import { appMetrics } from "../lib/metrics/appMetrics.js";
import { isOperationLimitExceededError, type OperationLimiter } from "../lib/operationLimiter.js";
import { globalCounters } from "../lib/rateLimitCounters.js";
import { createHandlerSession } from "../lib/sessionFactory.js";
import type { HintBlockReason, Room } from "../models/Room.js";
import { hintService } from "../services/HintService.js";

interface RoomLookup {
  getRoom(roomCode: string): Room | undefined;
}

type HintMessage = {
  role: "system" | "user";
  content: string;
};

interface HintRejection {
  reason: string;
  message: string;
  extra?: Record<string, unknown>;
  level?: "info" | "warn" | "error";
}

interface HintSession {
  io: Server;
  socket: Socket;
  logger: Logger;
  deps: HintHandlerDeps;
  room: Room;
  roomCode: string;
}

interface PreparedLLMHintRequest {
  problemId: string;
  messages: HintMessage[];
}

type GeneratedHint = { ok: true; hint: string } | { ok: false; clientMessage: string };

export interface HintHandlerDeps {
  roomLookup: RoomLookup;
  getDoc: (roomCode: string) => Y.Doc | undefined;
  groqClient?: {
    streamCompletion(messages: HintMessage[]): AsyncGenerator<string>;
  };
  enableLLMHintFallback: boolean;
  enableImportedProblemHints: boolean;
  maxLLMPromptChars: number;
  maxLLMHintChars: number;
  maxLLMCallsPerRoom: number;
  hintConsentMs?: number;
  hintCooldownMs?: number;
  ipRateLimiter?: RateLimitConsumer;
  llmLimiter?: OperationLimiter;
  llmCallsPerHourPerIp?: number;
  llmDailyLimit?: number;
  findStoredHint: (problemId: string, hintsUsed: number) => Promise<Hint | null>;
  findProblem: (problemId: string) => Promise<Problem | null>;
}

const DEFAULT_HINT_COOLDOWN_MS = 5_000;

// Per-room consent timers, keyed by roomCode. Cleared on approve, deny, timeout, or requester disconnect.
const consentTimers = new Map<string, NodeJS.Timeout>();

function clearConsentTimer(roomCode: string): void {
  const timer = consentTimers.get(roomCode);
  if (timer) {
    clearTimeout(timer);
    consentTimers.delete(roomCode);
  }
}

function emitHintLog(
  logger: Logger,
  level: HintRejection["level"],
  payload: Record<string, unknown>,
): void {
  switch (level) {
    case "warn":
      logger.warn(payload);
      return;
    case "error":
      logger.error(payload);
      return;
    default:
      logger.info(payload);
  }
}

function rejectHintRequest(session: HintSession, rejection: HintRejection): void {
  emitHintLog(session.logger, rejection.level, {
    event: "hint_request_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    ...rejection.extra,
    reason: rejection.reason,
  });
  emitMessageEvent({ socket: session.socket }, SocketEvents.HINT_ERROR, rejection.message);
}

function clearPendingHintRequest(session: HintSession): string | null {
  const requesterId = session.room.pendingHintRequest?.requestedBy ?? null;
  session.room.pendingHintRequest = null;
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, session.room.toSyncPayload());
  return requesterId;
}

function findRequester(room: Room, requesterId: string | null) {
  if (!requesterId) {
    return null;
  }

  return room.users.find((user) => user.id === requesterId) ?? null;
}

function createSession(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: HintHandlerDeps,
): HintSession | null {
  return createHandlerSession(socket, io, logger, deps.roomLookup, () => ({
    io,
    socket,
    logger,
    deps,
  }));
}

function getHintRequestRejection(
  session: HintSession,
  hintCooldownMs: number,
): HintRejection | null {
  const now = Date.now();
  const lastRequest = (session.socket.data.lastHintRequestTime as number | undefined) ?? 0;
  if (now - lastRequest < hintCooldownMs) {
    return {
      reason: "cooldown_active",
      message: "Please wait a few seconds before requesting another hint.",
    };
  }

  // Preserve existing semantics where any request attempt starts the cooldown window,
  // even if later validation rejects the request.
  session.socket.data.lastHintRequestTime = now;

  if (!session.room.problemId) {
    return {
      reason: "problem_not_selected",
      message: "Select a problem to request hints.",
    };
  }

  if (session.room.hintsUsed >= session.room.hintLimit) {
    return {
      reason: "hint_limit_reached",
      message: "No more hints available.",
      extra: {
        hints_used: session.room.hintsUsed,
        hint_limit: session.room.hintLimit,
      },
    };
  }

  if (session.room.isExecutionActive()) {
    return {
      reason: "execution_in_progress",
      message: "Cannot request hints while code is executing.",
    };
  }

  if (session.room.pendingHintRequest !== null) {
    return {
      reason: "hint_request_pending",
      message: "A hint request is already pending.",
    };
  }

  if (session.room.isHintStreamActive()) {
    return {
      reason: "hint_streaming_in_progress",
      message: "A hint is currently being delivered.",
    };
  }

  return null;
}

function sendPendingHintRequest(session: HintSession): void {
  const requester = session.room.users.find((user) => user.socketId === session.socket.id);
  if (!requester) {
    return;
  }

  session.room.pendingHintRequest = {
    requestedBy: requester.id,
    requestedAt: new Date().toISOString(),
  };
  session.logger.info({
    event: "hint_request_pending",
    ...handlerLogContext(session.roomCode, session.socket),
    requested_by: requester.id,
  });
  session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, session.room.toSyncPayload());

  const otherUser = session.room.users.find(
    (user) => user.connected && user.socketId !== session.socket.id,
  );
  if (!otherUser?.socketId) {
    return;
  }

  session.io.to(otherUser.socketId).emit(SocketEvents.HINT_PENDING, {
    requestedBy: requester.id,
    displayName: requester.displayName,
    hintsUsed: session.room.hintsUsed,
    hintLimit: session.room.hintLimit,
  } satisfies HintPendingPayload);

  startConsentTimer(session);
}

function startConsentTimer(session: HintSession): void {
  clearConsentTimer(session.roomCode);
  const timer = setTimeout(() => {
    consentTimers.delete(session.roomCode);
    if (!session.room.pendingHintRequest) {
      return;
    }

    const requester = findRequester(session.room, clearPendingHintRequest(session));
    if (!requester?.socketId) {
      return;
    }

    session.logger.info({
      event: "hint_request_denied",
      ...handlerLogContext(session.roomCode, session.socket),
      requested_by: requester.id,
      reason: "consent_timeout",
    });
    session.io.to(requester.socketId).emit(SocketEvents.HINT_DENIED);
  }, session.deps.hintConsentMs ?? TIMEOUTS.HINT_CONSENT_MS);

  consentTimers.set(session.roomCode, timer);
}

function handleHintDeny(session: HintSession, reason: "peer_denied" | "consent_timeout"): void {
  clearConsentTimer(session.roomCode);
  const requester = findRequester(session.room, clearPendingHintRequest(session));

  if (!requester?.socketId) {
    return;
  }

  session.logger.info({
    event: "hint_request_denied",
    ...handlerLogContext(session.roomCode, session.socket),
    requested_by: requester.id,
    reason,
  });
  session.io.to(requester.socketId).emit(SocketEvents.HINT_DENIED);
}

function emitHintDelivered(session: HintSession, fullHint: string, source: "stored" | "llm"): void {
  appMetrics.hintsDelivered.inc();
  const hintsRemaining = session.room.hintLimit - session.room.hintsUsed;
  session.logger.info({
    event: "hint_delivered",
    ...handlerLogContext(session.roomCode, session.socket),
    source,
    hints_remaining: hintsRemaining,
  });
  session.io.to(session.roomCode).emit(SocketEvents.HINT_DONE, {
    fullHint,
    hintsRemaining,
  } satisfies HintDonePayload);
}

const HINT_BLOCK_MESSAGES: Record<HintBlockReason, string> = {
  problem_changed: "The problem changed before the hint was ready. Request a new hint.",
  hint_streaming_in_progress: "A hint is currently being delivered.",
  hint_limit_reached: "No more hints available.",
  hint_already_delivered: "That hint was already delivered. Request another hint.",
  room_llm_limit_reached: "AI hint limit for this room has been reached.",
};

/** The problem and hint index a request started on. */
interface HintTarget {
  problemId: string;
  hintIndex: number;
}

function deliverStoredHint(
  session: HintSession,
  options: { target: HintTarget; hint: Hint },
): void {
  const { target, hint } = options;
  // Re-checked here because the early checks ran before the hint lookup.
  const recorded = session.room.recordStoredHint({ ...target, hintText: hint.hintText });
  if (!recorded.ok) {
    rejectHintRequest(session, {
      reason: recorded.reason,
      message: HINT_BLOCK_MESSAGES[recorded.reason],
    });
    return;
  }
  emitHintDelivered(session, hint.hintText, "stored");
}

function claimHintStream(session: HintSession, problemId: string): string | null {
  const start = session.room.startHintStream({
    problemId,
    llmCallLimit: session.deps.maxLLMCallsPerRoom,
  });
  if (start.ok) {
    return start.claim;
  }
  rejectHintRequest(session, { reason: start.reason, message: HINT_BLOCK_MESSAGES[start.reason] });
  return null;
}

function rejectLLMHintRequest(session: HintSession, rejection: HintRejection): null {
  rejectHintRequest(session, rejection);
  return null;
}

function classifyHintStreamFailure(streamErr: unknown): {
  reason: "output_policy" | "generation_failed";
  clientMessage: string;
} {
  if (streamErr instanceof Error && /empty|code|solution/i.test(streamErr.message)) {
    return {
      reason: "output_policy",
      clientMessage: "Generated hint was blocked by the output policy.",
    };
  }

  return {
    reason: "generation_failed",
    clientMessage: "Failed to generate hint. Please try again.",
  };
}

/** Consumes 1 per-IP LLM hint request; sends HINT_ERROR and returns true when it's rejected. */
async function isHintIpLimited(session: HintSession): Promise<boolean> {
  if (!session.deps.ipRateLimiter) {
    return false;
  }

  const clientIp = getClientIp(session.socket);
  const ipCheck = await checkRateLimit({
    limiter: session.deps.ipRateLimiter,
    bucket: "llm-hint",
    key: clientIp,
    limit: session.deps.llmCallsPerHourPerIp ?? 20,
    windowMs: 3_600_000,
    logger: session.logger,
    logContext: handlerLogContext(session.roomCode, session.socket),
  });
  if (!ipCheck) {
    emitMessageEvent(
      { socket: session.socket },
      SocketEvents.HINT_ERROR,
      "AI hints are unavailable right now. Try again shortly.",
    );
    return true;
  }
  if (ipCheck.allowed) {
    return false;
  }

  rejectHintRequest(session, {
    reason: "ip_limit_reached",
    message: `Too many hint requests. Try again in ${ipCheck.retryAfterSeconds}s.`,
    extra: { client_ip: clientIp, retry_after_seconds: ipCheck.retryAfterSeconds },
    level: "warn",
  });
  return true;
}

async function prepareLLMHintRequest(
  session: HintSession,
  problemId: string,
): Promise<PreparedLLMHintRequest | null> {
  if (!session.deps.enableLLMHintFallback) {
    return rejectLLMHintRequest(session, {
      reason: "llm_fallback_disabled",
      message: "No more curated hints available for this problem.",
    });
  }

  if (session.room.llmCallsUsed >= session.deps.maxLLMCallsPerRoom) {
    return rejectLLMHintRequest(session, {
      reason: "room_llm_limit_reached",
      message: "AI hint limit for this room has been reached.",
      extra: {
        llm_calls_used: session.room.llmCallsUsed,
        llm_call_limit: session.deps.maxLLMCallsPerRoom,
      },
    });
  }

  if (await isHintIpLimited(session)) {
    return null;
  }

  if (!(await globalCounters.canCallLLM(session.deps.llmDailyLimit ?? 500))) {
    return rejectLLMHintRequest(session, {
      reason: "daily_llm_limit_reached",
      message: "Daily AI hint limit reached. Please try again tomorrow.",
      extra: {
        daily_limit: session.deps.llmDailyLimit ?? 500,
      },
      level: "warn",
    });
  }

  if (!session.deps.groqClient) {
    return rejectLLMHintRequest(session, {
      reason: "groq_client_missing",
      message: "AI hint fallback is unavailable because Groq is not configured.",
      level: "error",
    });
  }

  const problem = await session.deps.findProblem(problemId);
  if (!problem) {
    return rejectLLMHintRequest(session, {
      reason: "problem_not_found",
      message: "Problem not found.",
      extra: {
        problem_id: problemId,
      },
      level: "warn",
    });
  }

  if (problem.source === "user_submitted" && !session.deps.enableImportedProblemHints) {
    return rejectLLMHintRequest(session, {
      reason: "imported_problem_hints_disabled",
      message: "AI hints for imported problems are disabled.",
      extra: {
        problem_id: problemId,
      },
    });
  }

  const currentCode = session.deps.getDoc(session.roomCode)?.getText("monaco").toString() ?? "";
  return {
    problemId,
    messages: hintService.buildLLMMessages(
      {
        description: problem.description,
        constraints: problem.constraints,
        currentCode,
        hintLevel: Math.min(session.room.hintsUsed + 1, 3),
        previousHints: session.room.hintHistory,
      },
      session.deps.maxLLMPromptChars,
    ),
  };
}

async function reserveLLMQuota(session: HintSession): Promise<boolean> {
  if (await globalCounters.reserveLLMCall(session.deps.llmDailyLimit ?? 500)) {
    return true;
  }

  rejectLLMHintRequest(session, {
    reason: "daily_llm_limit_reached",
    message: "Daily AI hint limit reached. Please try again tomorrow.",
    extra: {
      daily_limit: session.deps.llmDailyLimit ?? 500,
    },
    level: "warn",
  });
  return false;
}

// Claims before the quota and the provider call because the early checks ran several awaits ago.
async function claimAndStreamLLMHint(
  session: HintSession,
  request: PreparedLLMHintRequest,
): Promise<void> {
  const claim = claimHintStream(session, request.problemId);
  if (!claim) {
    return;
  }
  try {
    if (!(await reserveLLMQuota(session))) {
      session.room.finishHintStream(claim, { refundUsage: true });
      return;
    }
    await streamLLMHint(session, { request, claim });
  } catch (err) {
    // No-op if the stream already finished. deliverHint sends the error.
    session.room.finishHintStream(claim, { refundUsage: true });
    throw err;
  }
}

async function streamLLMHint(
  session: HintSession,
  options: { request: PreparedLLMHintRequest; claim: string },
): Promise<void> {
  const { claim } = options;
  const outcome = await generateLLMHint(session, options.request);
  // A stream that lost its claim keeps its reserved counts and records nothing.
  const isOwner = session.room.finishHintStream(claim, { refundUsage: !outcome.ok });
  if (!isOwner) {
    session.logger.warn({
      event: "hint_stream_claim_lost",
      ...handlerLogContext(session.roomCode, session.socket),
      delivered: outcome.ok,
    });
  }

  if (!outcome.ok) {
    emitMessageEvent({ socket: session.socket }, SocketEvents.HINT_ERROR, outcome.clientMessage);
    return;
  }
  if (isOwner) {
    session.room.hintHistory.push(outcome.hint);
  }
  emitHintDelivered(session, outcome.hint, "llm");
}

async function generateLLMHint(
  session: HintSession,
  request: PreparedLLMHintRequest,
): Promise<GeneratedHint> {
  let generatedHint = "";
  const maxAccumulateChars = session.deps.maxLLMHintChars * 2;
  const groqStart = Date.now();

  try {
    for await (const chunk of session.deps.groqClient?.streamCompletion(request.messages) ?? []) {
      generatedHint += chunk;
      session.io.to(session.roomCode).emit(SocketEvents.HINT_CHUNK, { text: chunk });
      if (generatedHint.length > maxAccumulateChars) {
        break;
      }
    }

    const durationMs = Date.now() - groqStart;
    appMetrics.llmLatencyMs.record(durationMs);
    session.logger.info(
      {
        event: "hint_stream_completed",
        ...handlerLogContext(session.roomCode, session.socket),
        dependency: "groq",
        duration_ms: durationMs,
      },
      "Groq LLM streaming completed",
    );

    return {
      ok: true,
      hint: hintService.sanitizeLLMHint(generatedHint, session.deps.maxLLMHintChars),
    };
  } catch (streamErr) {
    const durationMs = Date.now() - groqStart;
    const failure = classifyHintStreamFailure(streamErr);
    session.logger.error(
      {
        event: "hint_stream_failed",
        err: streamErr,
        ...handlerLogContext(session.roomCode, session.socket),
        dependency: "groq",
        duration_ms: durationMs,
        failure_reason: failure.reason,
        ...dependencyErrorLogFields(streamErr),
      },
      "LLM hint streaming failed",
    );
    return { ok: false, clientMessage: failure.clientMessage };
  }
}

async function deliverHint(session: HintSession): Promise<void> {
  // Read before any await so a problem switch during the request is caught at the claim.
  const { problemId, hintsUsed: hintIndex } = session.room;
  if (!problemId) {
    rejectHintRequest(session, {
      reason: "problem_not_selected",
      message: "Select a problem to request hints.",
    });
    return;
  }

  try {
    const hint = await session.deps.findStoredHint(problemId, hintIndex);
    if (hint) {
      deliverStoredHint(session, { target: { problemId, hintIndex }, hint });
      return;
    }

    const llmRequest = await prepareLLMHintRequest(session, problemId);
    if (!llmRequest) {
      return;
    }

    await runLLMHintOperation(session, () => claimAndStreamLLMHint(session, llmRequest));
  } catch (err) {
    reportHintDeliveryError(session, err);
  }
}

function reportHintDeliveryError(session: HintSession, err: unknown): void {
  if (isOperationLimitExceededError(err)) {
    session.logger.warn({
      event: "hint_request_rejected",
      ...handlerLogContext(session.roomCode, session.socket),
      operation: err.operation,
      retry_after_seconds: err.retryAfterSeconds,
      reason: "server_capacity_reached",
    });
    emitMessageEvent(
      { socket: session.socket },
      SocketEvents.HINT_ERROR,
      `AI hint service is busy. Try again in ${err.retryAfterSeconds}s.`,
    );
    return;
  }

  session.logger.error(
    {
      event: "hint_delivery_failed",
      err,
      ...handlerLogContext(session.roomCode, session.socket),
      ...dependencyErrorLogFields(err),
    },
    "Failed to deliver hint",
  );
  emitMessageEvent(
    { socket: session.socket },
    SocketEvents.HINT_ERROR,
    "Failed to retrieve hint. Please try again.",
  );
}

async function runLLMHintOperation(
  session: HintSession,
  operation: () => Promise<void>,
): Promise<void> {
  if (!session.deps.llmLimiter) {
    await operation();
    return;
  }
  await session.deps.llmLimiter.run(operation);
}

async function handleHintRequest(session: HintSession, hintCooldownMs: number): Promise<void> {
  const rejection = getHintRequestRejection(session, hintCooldownMs);
  if (rejection) {
    rejectHintRequest(session, rejection);
    return;
  }

  if (session.room.connectedUserCount() <= 1) {
    await deliverHint(session);
    return;
  }

  sendPendingHintRequest(session);
}

async function handleHintApprove(session: HintSession): Promise<void> {
  if (!session.room.pendingHintRequest) {
    return;
  }

  clearConsentTimer(session.roomCode);
  clearPendingHintRequest(session);
  session.logger.info({
    event: "hint_request_approved",
    ...handlerLogContext(session.roomCode, session.socket),
  });
  await deliverHint(session);
}

function handleRequesterDisconnect(session: HintSession): void {
  if (!session.room.pendingHintRequest) {
    return;
  }

  // Room handler clears socketId before this runs, so match by checking whether
  // the original requester is now marked disconnected.
  const requester = session.room.users.find(
    (user) => user.id === session.room.pendingHintRequest?.requestedBy,
  );
  if (requester && !requester.connected) {
    clearConsentTimer(session.roomCode);
    clearPendingHintRequest(session);
  }
}

export function registerHintHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: HintHandlerDeps,
): void {
  const hintCooldownMs = deps.hintCooldownMs ?? DEFAULT_HINT_COOLDOWN_MS;

  socket.on(SocketEvents.HINT_REQUEST, async () => {
    const session = createSession(io, socket, logger, deps);
    if (!session) {
      return;
    }

    await handleHintRequest(session, hintCooldownMs);
  });

  socket.on(SocketEvents.HINT_APPROVE, async () => {
    const session = createSession(io, socket, logger, deps);
    if (!session) {
      return;
    }

    await handleHintApprove(session);
  });

  socket.on(SocketEvents.HINT_DENY, () => {
    const session = createSession(io, socket, logger, deps);
    if (!session?.room.pendingHintRequest) {
      return;
    }

    handleHintDeny(session, "peer_denied");
  });

  socket.on("disconnect", () => {
    const session = createSession(io, socket, logger, deps);
    if (!session) {
      return;
    }

    handleRequesterDisconnect(session);
  });
}
