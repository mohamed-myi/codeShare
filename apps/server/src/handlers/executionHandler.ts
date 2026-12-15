import type {
  BoilerplateTemplate,
  ExecutionRenewedPayload,
  ExecutionResult,
  ExecutionStartedPayload,
  Problem,
  TestCase,
} from "@codeshare/shared";
import {
  ExecutionErrorType,
  formatRetryAfter,
  harnessResultSchema,
  RUNNER_UNAVAILABLE_MESSAGE,
  SocketEvents,
} from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type * as Y from "yjs";
import { claimRenewIntervalMs, startClaimRenewal } from "../lib/claimRenewal.js";
import { dependencyErrorLogFields } from "../lib/dependencyError.js";
import { type EmissionScope, emitExecutionError } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import { appMetrics } from "../lib/metrics/appMetrics.js";
import { isOperationLimitExceededError, type OperationLimiter } from "../lib/operationLimiter.js";
import { globalCounters } from "../lib/rateLimitCounters.js";
import { createStoreHandlerSession, type StoreHandlerSession } from "../lib/sessionFactory.js";
import { type Committed, committed, emitVersioned, withStateVersion } from "../lib/stateVersion.js";
import {
  type ClaimAttempt,
  type ClaimCheck,
  type ClaimedExecution,
  claimExecution,
  EDITOR_RESET_PENDING,
  executionStaleInField,
  type FinishOptions,
  finishClaim,
  renewClaim,
} from "../models/executionClaims.js";
import type { RoomStore } from "../models/RoomStore.js";
import { executionService, type HarnessCase } from "../services/ExecutionService.js";
import type { InterviewerEvents } from "./interviewerHandler.js";

const MAX_STDERR_CHARS = 500;
const CLAIM_LOST = "Execution was cancelled because another run started.";
const CLAIM_EXPIRED = "The run expired or the problem was selected again. Run it again.";
const PROBLEM_CHANGED = "The problem changed during the run. Run it again.";
const ROOM_NOT_FOUND = "Room not found.";

type ExecutionType = "run" | "submit";

interface Judge0Response {
  stdout: string | null;
  stderr: string | null;
  status: { id: number; description: string };
  time: string | null;
  memory: number | null;
}

interface ExecutionContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  deps: ExecutionHandlerDeps;
  executionType: ExecutionType;
}

// `room` is the snapshot from before the claim. Read run inputs from the claim instead.
type ExecutionSession = StoreHandlerSession<ExecutionContext>;

type ExecutionOutcome =
  | { kind: "result"; result: ExecutionResult }
  | {
      kind: "error";
      errorType: ExecutionErrorType;
      message: string;
      scope: EmissionScope;
      isRunStillActive?: boolean;
    };

interface LoadedExecutionResources {
  code: string;
  testCases: TestCase[];
  boilerplate: BoilerplateTemplate;
  problem: Problem;
}

interface ParsedHarnessResult {
  results: HarnessCase[];
  userStdout: string;
  metadata?: {
    userStdoutTruncated?: boolean;
  };
}

interface ExecutionProgress {
  submissionReserved: boolean;
  // Set by the first renewal that lost the claim or failed. The run then ends with it.
  renewalOutcome: ExecutionOutcome | null;
}

export interface ExecutionHandlerDeps {
  roomStore: RoomStore;
  loadDoc: (roomCode: string) => Promise<Y.Doc>;
  judge0Client: {
    submit(source: string, timeLimitMs: number): Promise<Judge0Response>;
    // True while the breaker would refuse the call. Optional for test doubles.
    wouldReject?(): boolean;
  };
  dailyLimit: number;
  maxCodeBytes: number;
  ipRateLimiter?: RateLimitConsumer;
  operationLimiter?: OperationLimiter;
  judge0ExecPerHour?: number;
  findVisible: (problemId: string) => Promise<TestCase[]>;
  findByProblemId: (problemId: string) => Promise<TestCase[]>;
  findBoilerplate: (problemId: string, language: string) => Promise<BoilerplateTemplate | null>;
  findProblem: (problemId: string) => Promise<Problem | null>;
  interviewers?: InterviewerEvents;
}

function sanitizeStderr(stderr: string | null): string {
  if (!stderr) {
    return "Unknown error.";
  }

  const stripped = stderr.replace(
    /\/(?:usr|home|tmp|var|etc|opt|root|proc|sys|lib|run|snap|nix|srv|mnt|media|boot)\/[^\s:]*/g,
    "",
  );
  return stripped.length > MAX_STDERR_CHARS
    ? `${stripped.slice(0, MAX_STDERR_CHARS)}...`
    : stripped;
}

function errorOutcome(
  errorType: ExecutionErrorType,
  message: string,
  scope: EmissionScope = "room",
): ExecutionOutcome {
  return { kind: "error", errorType, message, scope };
}

/** Every failure that isn't the user's code or a limit the user hit: 1 type, 1 fixed text. */
function runnerUnavailable(scope: EmissionScope = "room"): ExecutionOutcome {
  return errorOutcome(ExecutionErrorType.RUNNER_UNAVAILABLE, RUNNER_UNAVAILABLE_MESSAGE, scope);
}

function emitToRequester(
  session: ExecutionSession,
  errorType: ExecutionErrorType,
  message: string,
  stateVersion?: number,
): void {
  emitExecutionError({ socket: session.socket }, { errorType, message, stateVersion }, "socket");
}

async function openExecutionSession(context: ExecutionContext): Promise<ExecutionSession | null> {
  try {
    return await createStoreHandlerSession({
      socket: context.socket,
      store: context.deps.roomStore,
      buildContext: () => context,
      validateRoom: (room) => room.problemId !== null,
    });
  } catch (err) {
    context.logger.error(
      {
        event: "execution_room_read_failed",
        err,
        ...handlerLogContext(context.socket.data.roomCode as string | undefined, context.socket),
        execution_type: context.executionType,
      },
      "Failed to read the room for an execution",
    );
    emitExecutionError(
      { socket: context.socket },
      {
        errorType: ExecutionErrorType.RUNNER_UNAVAILABLE,
        message: RUNNER_UNAVAILABLE_MESSAGE,
      },
      "socket",
    );
    return null;
  }
}

async function checkIpExecutionLimit(session: ExecutionSession): Promise<boolean> {
  if (!session.deps.ipRateLimiter) {
    return true;
  }

  const clientIp = getClientIp(session.socket);
  const ipCheck = await checkRateLimit({
    limiter: session.deps.ipRateLimiter,
    bucket: "judge0-exec",
    key: clientIp,
    limit: session.deps.judge0ExecPerHour ?? 30,
    windowMs: 3_600_000,
    logger: session.logger,
    logContext: handlerLogContext(session.roomCode, session.socket),
  });
  if (!ipCheck) {
    // The limit couldn't be checked, which isn't a limit the user hit.
    emitToRequester(session, ExecutionErrorType.RUNNER_UNAVAILABLE, RUNNER_UNAVAILABLE_MESSAGE);
    return false;
  }
  if (ipCheck.allowed) {
    return true;
  }

  session.logger.warn({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    client_ip: clientIp,
    retry_after_seconds: ipCheck.retryAfterSeconds,
    reason: "ip_limit_reached",
  });
  emitToRequester(
    session,
    ExecutionErrorType.IP_LIMIT,
    `Too many executions. ${formatRetryAfter(ipCheck.retryAfterSeconds)}`,
  );
  return false;
}

function rejectWhileResetPending(session: ExecutionSession): void {
  session.logger.info({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    reason: "editor_reset_pending",
  });
  emitToRequester(session, ExecutionErrorType.EDITOR_RESET_PENDING, EDITOR_RESET_PENDING);
}

async function takeClaim(
  session: ExecutionSession,
): Promise<(ClaimedExecution & { stateVersion: number }) | null> {
  let committedAttempt: Committed<ClaimAttempt> | undefined;
  try {
    const request = { socketId: session.socket.id, executionType: session.executionType };
    committedAttempt = await session.updateRoom(committed((room) => claimExecution(room, request)));
  } catch (err) {
    session.logger.error(
      {
        event: "execution_claim_failed",
        err,
        ...handlerLogContext(session.roomCode, session.socket),
        execution_type: session.executionType,
      },
      "Failed to claim the room for an execution",
    );
    emitToRequester(session, ExecutionErrorType.RUNNER_UNAVAILABLE, RUNNER_UNAVAILABLE_MESSAGE);
    return null;
  }

  if (!committedAttempt) {
    emitToRequester(session, ExecutionErrorType.API_ERROR, ROOM_NOT_FOUND);
    return null;
  }
  const { value: attempt, stateVersion } = committedAttempt;
  if (!attempt.ok) {
    session.logger.info({
      event: "execution_rejected",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      reason: attempt.isRunActive ? "run_active" : attempt.reason,
    });
    if (attempt.isRunActive) {
      // The refusal changes no run state, so it has no version and keeps the requester locked
      // on the other run, whose execution:started may still reach them.
      emitExecutionError(
        { socket: session.socket },
        { errorType: attempt.errorType, message: attempt.reason, isRunStillActive: true },
        "socket",
      );
      return null;
    }
    emitToRequester(session, attempt.errorType, attempt.reason, stateVersion);
    return null;
  }

  const { ok: _ok, ...claimed } = attempt;
  return { ...claimed, stateVersion };
}

async function readCurrentCode(session: ExecutionSession): Promise<string> {
  return (await session.deps.loadDoc(session.roomCode)).getText("monaco").toString();
}

function codeSizeOutcome(session: ExecutionSession, code: string): ExecutionOutcome | null {
  const codeSizeBytes = Buffer.byteLength(code, "utf8");
  if (codeSizeBytes <= session.deps.maxCodeBytes) {
    return null;
  }

  session.logger.warn({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    code_size_bytes: codeSizeBytes,
    max_code_bytes: session.deps.maxCodeBytes,
    reason: "code_too_large",
  });
  return errorOutcome(
    ExecutionErrorType.CODE_SIZE_LIMIT,
    `Code size limit exceeded (${session.deps.maxCodeBytes} bytes).`,
  );
}

async function loadTestCases(
  session: ExecutionSession,
  claimed: ClaimedExecution,
): Promise<TestCase[]> {
  if (session.executionType === "submit") {
    return session.deps.findByProblemId(claimed.problemId);
  }

  const visible = await session.deps.findVisible(claimed.problemId);
  return [
    ...visible,
    ...claimed.customTestCases.map((testCase, index) => ({
      id: `custom-${index}`,
      problemId: claimed.problemId,
      input: testCase.input,
      expectedOutput: testCase.expectedOutput,
      isVisible: true,
      orderIndex: visible.length + index,
    })),
  ];
}

async function loadExecutionResources(
  session: ExecutionSession,
  claimed: ClaimedExecution,
): Promise<LoadedExecutionResources | ExecutionOutcome> {
  const code = await readCurrentCode(session);
  const tooLarge = codeSizeOutcome(session, code);
  if (tooLarge) {
    return tooLarge;
  }

  const [testCases, boilerplate, problem] = await Promise.all([
    loadTestCases(session, claimed),
    session.deps.findBoilerplate(claimed.problemId, claimed.language),
    session.deps.findProblem(claimed.problemId),
  ]);

  if (!boilerplate || !problem) {
    session.logger.error({
      event: "execution_configuration_missing",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      problem_id: claimed.problemId,
    });
    return runnerUnavailable();
  }

  return { code, testCases, boilerplate, problem };
}

async function reserveSubmission(session: ExecutionSession): Promise<boolean> {
  if (await globalCounters.reserveSubmission(session.deps.dailyLimit)) {
    return true;
  }

  session.logger.warn({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    daily_limit: session.deps.dailyLimit,
    reason: "global_limit_reached",
  });
  return false;
}

const JUDGE0_LAST_RUNTIME_STATUS = 12;

function judge0StatusOutcome(response: Judge0Response): ExecutionOutcome | null {
  const statusId = response.status.id;
  if (statusId === 6) {
    return errorOutcome(ExecutionErrorType.COMPILATION_ERROR, sanitizeStderr(response.stderr));
  }
  if (statusId === 5) {
    return errorOutcome(ExecutionErrorType.TIMEOUT, "Time limit exceeded.");
  }
  // 7-12 are signals and non-zero exits of the user's code.
  if (statusId >= 7 && statusId <= JUDGE0_LAST_RUNTIME_STATUS) {
    return errorOutcome(ExecutionErrorType.RUNTIME_ERROR, sanitizeStderr(response.stderr));
  }
  // 13 (Internal Error), 14 (Exec Format Error) and any newer status are the runner's.
  if (statusId > JUDGE0_LAST_RUNTIME_STATUS) {
    return runnerUnavailable();
  }
  return null;
}

function buildResult(
  session: ExecutionSession,
  parsed: ParsedHarnessResult,
  testCases: TestCase[],
): ExecutionResult | null {
  if (session.executionType === "run") {
    return executionService.buildRunResult(
      parsed.results,
      parsed.userStdout,
      testCases,
      parsed.metadata,
    );
  }
  return executionService.buildSubmitResult(parsed.results, testCases);
}

function acceptedResultOutcome(
  session: ExecutionSession,
  response: Judge0Response,
  testCases: TestCase[],
  nonce: string,
): ExecutionOutcome {
  const stdout = response.stdout ?? "";
  const harnessModuleError = executionService.parseHarnessModuleError(stdout, nonce);
  if (harnessModuleError) {
    return errorOutcome(harnessModuleError.errorType, sanitizeStderr(harnessModuleError.error));
  }

  const parsed = executionService.parseResult(stdout, nonce);
  if (!parsed.ok && parsed.reason === "payload_too_large") {
    return errorOutcome(
      ExecutionErrorType.OUTPUT_LIMIT,
      "Execution output exceeded the allowed size.",
    );
  }

  const validated = parsed.ok ? harnessResultSchema.safeParse(parsed.data) : null;
  const result = validated?.success ? buildResult(session, validated.data, testCases) : null;
  if (!result) {
    session.logger.error({
      event: "execution_result_unreadable",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      reason: parsed.ok ? "validation_failed" : parsed.reason,
    });
    return runnerUnavailable();
  }
  return { kind: "result", result };
}

async function submitExecution(
  session: ExecutionSession,
  resources: LoadedExecutionResources,
): Promise<ExecutionOutcome> {
  const nonce = executionService.generateNonce();
  const harness = executionService.buildHarness(
    resources.code,
    resources.testCases,
    resources.boilerplate.methodName,
    nonce,
  );

  const judge0Start = Date.now();
  const response = await session.deps.judge0Client.submit(harness, resources.problem.timeLimitMs);
  const durationMs = Date.now() - judge0Start;
  appMetrics.executionLatencyMs.record(durationMs);
  session.logger.info(
    {
      event: "execution_dependency_completed",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      dependency: "judge0",
      duration_ms: durationMs,
      status_id: response.status.id,
    },
    "Judge0 submission completed",
  );

  return (
    judge0StatusOutcome(response) ??
    acceptedResultOutcome(session, response, resources.testCases, nonce)
  );
}

function lostClaimMessage(check: ClaimCheck): string {
  if (check.problemChanged) return PROBLEM_CHANGED;
  return check.isOtherRunActive ? CLAIM_LOST : CLAIM_EXPIRED;
}

/** A run that lost its claim sends only why it stopped, never its own output. */
function lostClaimOutcome(check: ClaimCheck): ExecutionOutcome {
  return {
    kind: "error",
    errorType: ExecutionErrorType.API_ERROR,
    message: lostClaimMessage(check),
    // A newer active run unlocks the room when it ends.
    scope: check.isOtherRunActive ? "socket" : "room",
    isRunStillActive: check.isOtherRunActive,
  };
}

// Clients set their unlock timers from the start, so they need the restarted clock too.
function announceRenewal(session: ExecutionSession, renewal: Committed<number | null>): void {
  const { executionStaleInMs } = executionStaleInField(renewal.value);
  if (executionStaleInMs === undefined) return;
  const renewed: ExecutionRenewedPayload = { executionStaleInMs };
  emitVersioned(session.io.to(session.roomCode), SocketEvents.EXECUTION_RENEWED, {
    ...renewed,
    stateVersion: renewal.stateVersion,
  });
}

/** Restarts the claim's stale clock. Returns null on success, else the outcome the run ends with. */
async function renewExecutionClaim(
  session: ExecutionSession,
  claimed: ClaimedExecution,
): Promise<ExecutionOutcome | null> {
  let renewal: Committed<ClaimCheck> | undefined;
  try {
    renewal = await session.updateRoom(committed((room) => renewClaim(room, claimed)));
  } catch (err) {
    session.logger.error(
      {
        event: "execution_claim_renew_failed",
        err,
        ...handlerLogContext(session.roomCode, session.socket),
        execution_type: session.executionType,
      },
      "Failed to renew the execution claim",
    );
    // EXECUTION_STARTED already went to the room.
    return runnerUnavailable();
  }
  const check = renewal?.value;
  if (renewal && check?.isOwner) {
    announceRenewal(session, { value: check.staleAtMs, stateVersion: renewal.stateVersion });
    return null;
  }

  session.logger.warn({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    reason: check ? "claim_lost" : "room_not_found",
    problem_changed: check?.problemChanged,
    other_run_active: check?.isOtherRunActive,
  });
  return check
    ? lostClaimOutcome(check)
    : errorOutcome(ExecutionErrorType.API_ERROR, ROOM_NOT_FOUND, "socket");
}

async function runAtJudge0Slot(
  session: ExecutionSession,
  claimed: ClaimedExecution,
  resources: LoadedExecutionResources,
  progress: ExecutionProgress,
): Promise<ExecutionOutcome> {
  // Checked last before a submission is spent.
  const ended = progress.renewalOutcome ?? (await renewExecutionClaim(session, claimed));
  if (ended) {
    return ended;
  }
  if (session.deps.judge0Client.wouldReject?.() === true) {
    // The breaker would refuse the call, so no daily run is spent on it.
    session.logger.warn({
      event: "execution_rejected",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      reason: "circuit_open",
    });
    return runnerUnavailable();
  }
  if (!(await reserveSubmission(session))) {
    return errorOutcome(
      ExecutionErrorType.GLOBAL_LIMIT,
      "Daily execution limit reached. Please try again tomorrow.",
    );
  }
  progress.submissionReserved = true;
  return submitExecution(session, resources);
}

function failureOutcome(session: ExecutionSession, err: unknown): ExecutionOutcome {
  appMetrics.executionsFailed.inc();
  if (isOperationLimitExceededError(err)) {
    session.logger.warn({
      event: "execution_rejected",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      operation: err.operation,
      retry_after_seconds: err.retryAfterSeconds,
      reason: "server_capacity_reached",
    });
    return runnerUnavailable();
  }

  session.logger.error(
    {
      event: "execution_failed",
      err,
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      execution_error_type: ExecutionErrorType.RUNNER_UNAVAILABLE,
      aborted: err instanceof DOMException && err.name === "AbortError",
      ...dependencyErrorLogFields(err),
    },
    "Execution failed",
  );
  // The cause stays in the log. The client gets only the fixed text.
  return runnerUnavailable();
}

/** Runs the claimed execution with no room held. Never throws. */
async function runClaimedExecution(
  session: ExecutionSession,
  claimed: ClaimedExecution,
  progress: ExecutionProgress,
): Promise<ExecutionOutcome> {
  try {
    const resources = await loadExecutionResources(session, claimed);
    if ("kind" in resources) {
      return resources;
    }
    return await runJudge0Operation(session, () =>
      runAtJudge0Slot(session, claimed, resources, progress),
    );
  } catch (err) {
    return failureOutcome(session, err);
  }
}

/** Runs the claimed execution and renews its claim on a timer until it ends. Never throws. */
async function runWhileRenewing(
  session: ExecutionSession,
  claimed: ClaimedExecution,
  progress: ExecutionProgress,
): Promise<ExecutionOutcome> {
  // Renews while queued too, so a long wait for a Judge0 slot can't expire a live claim.
  const renewal = startClaimRenewal(claimRenewIntervalMs(claimed.staleWindowMs), async () => {
    progress.renewalOutcome ??= await renewExecutionClaim(session, claimed);
    return progress.renewalOutcome === null;
  });
  let outcome: ExecutionOutcome;
  try {
    outcome = await runClaimedExecution(session, claimed, progress);
  } finally {
    await renewal.stop();
  }
  // The run ended at the failed renewal, so its own output is dropped.
  return progress.renewalOutcome ?? outcome;
}

/** Returns null when the room is gone or the store failed. */
async function releaseClaim(
  session: ExecutionSession,
  options: FinishOptions,
): Promise<Committed<ClaimCheck> | null> {
  const logContext = {
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    submission_reserved: options.submissionReserved,
  };
  try {
    const finished = await session.updateRoom(committed((room) => finishClaim(room, options)));
    const check = finished?.value;
    if (check?.isOwner === false) {
      session.logger.warn({
        event: "execution_claim_lost",
        ...logContext,
        problem_changed: check.problemChanged,
        other_run_active: check.isOtherRunActive,
      });
    }
    return finished ?? null;
  } catch (err) {
    // The claim expires once it goes stale.
    session.logger.error(
      { event: "execution_finish_failed", err, ...logContext },
      "Failed to release the execution claim",
    );
    return null;
  }
}

function deliverOutcome(
  session: ExecutionSession,
  outcome: ExecutionOutcome,
  stateVersion: number | undefined,
): void {
  if (outcome.kind === "error") {
    const { errorType, message, isRunStillActive, scope } = outcome;
    emitExecutionError(
      { io: session.io, socket: session.socket, roomCode: session.roomCode },
      { errorType, message, isRunStillActive, stateVersion },
      scope,
    );
    return;
  }

  session.io
    .to(session.roomCode)
    .emit(SocketEvents.EXECUTION_RESULT, withStateVersion(outcome.result, stateVersion));
  appMetrics.executionsCompleted.inc();
  if (session.room.interviewerEnabled) {
    void session.deps.interviewers?.send(session.roomCode, {
      type: "execution_result",
      result: outcome.result,
    });
  }
}

async function handleExecution(session: ExecutionSession): Promise<void> {
  // Fails fast on the snapshot, before an IP token is spent. The claim checks it again.
  if (session.room.isEditorResetPending) {
    rejectWhileResetPending(session);
    return;
  }
  if (!(await checkIpExecutionLimit(session))) {
    return;
  }
  const claimed = await takeClaim(session);
  if (!claimed) {
    return;
  }

  appMetrics.executionsStarted.inc();
  const started: ExecutionStartedPayload = {
    executionType: session.executionType,
    ...(claimed.startedBy ? { startedBy: claimed.startedBy.displayName } : {}),
    ...executionStaleInField(claimed.staleAtMs),
  };
  emitVersioned(session.io.to(session.roomCode), SocketEvents.EXECUTION_STARTED, {
    ...started,
    stateVersion: claimed.stateVersion,
  });

  const progress: ExecutionProgress = { submissionReserved: false, renewalOutcome: null };
  const outcome = await runWhileRenewing(session, claimed, progress);
  const finished = await releaseClaim(session, {
    claim: claimed.claim,
    problemId: claimed.problemId,
    // A run that ended with the runner error gives the room's run back (the daily run stays used).
    submissionReserved:
      progress.submissionReserved &&
      !(outcome.kind === "error" && outcome.errorType === ExecutionErrorType.RUNNER_UNAVAILABLE),
  });
  const check = finished?.value;
  deliverOutcome(
    session,
    check?.isOwner === false ? lostClaimOutcome(check) : outcome,
    finished?.stateVersion,
  );
}

async function runJudge0Operation(
  session: ExecutionSession,
  operation: () => Promise<ExecutionOutcome>,
): Promise<ExecutionOutcome> {
  if (!session.deps.operationLimiter) {
    return operation();
  }
  return session.deps.operationLimiter.run(operation);
}

export function registerExecutionHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: ExecutionHandlerDeps,
): void {
  const registerHandler = (executionType: ExecutionType) => async () => {
    const session = await openExecutionSession({ io, socket, logger, deps, executionType });
    if (!session) {
      return;
    }

    await handleExecution(session);
  };

  socket.on(SocketEvents.CODE_RUN, registerHandler("run"));
  socket.on(SocketEvents.CODE_SUBMIT, registerHandler("submit"));
}
