import { formatRetryAfter } from "@codeshare/shared";
import type { EmissionScope } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import { globalCounters } from "../lib/rateLimitCounters.js";
import type { HintTarget } from "../models/hintRequests.js";
import type { Room } from "../models/Room.js";
import { type HintMessage, hintService } from "../services/HintService.js";
import {
  type HintContext,
  type HintRejection,
  rejectHint,
  rejectRoomGone,
  sendHintError,
} from "./hintContext.js";

export interface LLMHintRequest {
  target: HintTarget;
  // Who hears about rejections before the claim. Everything after the claim goes to the room.
  scope: EmissionScope;
}

export interface PreparedLLMHintRequest extends LLMHintRequest {
  messages: HintMessage[];
}

export const DEFAULT_LLM_DAILY_LIMIT = 500;

export function dailyLimitRejection(ctx: HintContext): HintRejection {
  return {
    reason: "daily_llm_limit_reached",
    message: "Daily AI hint limit reached. Please try again tomorrow.",
    extra: { daily_limit: ctx.deps.llmDailyLimit ?? DEFAULT_LLM_DAILY_LIMIT },
    level: "warn",
  };
}

/** Runs the checks that need no claim. Returns null after it sent the rejection. */
export async function prepareLLMHintRequest(
  ctx: HintContext,
  request: LLMHintRequest,
): Promise<PreparedLLMHintRequest | null> {
  const reject = (rejection: HintRejection) => {
    rejectHint(ctx, rejection, request.scope);
    return null;
  };
  if (!ctx.deps.enableLLMHintFallback) {
    return reject({
      reason: "llm_fallback_disabled",
      message: "No more curated hints available for this problem.",
    });
  }

  const snapshot = await ctx.deps.store.get(ctx.roomCode);
  if (!snapshot) {
    rejectRoomGone(ctx, request.scope);
    return null;
  }
  const llmLimitRejection = roomLLMLimitRejection(ctx, snapshot);
  if (llmLimitRejection) return reject(llmLimitRejection);

  if (await isHintIpLimited(ctx, request.scope)) return null;
  if (!(await globalCounters.canCallLLM(ctx.deps.llmDailyLimit ?? DEFAULT_LLM_DAILY_LIMIT))) {
    return reject(dailyLimitRejection(ctx));
  }
  if (!ctx.deps.groqClient) {
    return reject({
      reason: "groq_client_missing",
      message: "AI hint fallback is unavailable because Groq is not configured.",
      level: "error",
    });
  }

  return buildPreparedRequest(ctx, { request, previousHints: snapshot.hintHistory });
}

function roomLLMLimitRejection(ctx: HintContext, snapshot: Room): HintRejection | null {
  if (snapshot.llmCallsUsed < ctx.deps.maxLLMCallsPerRoom) return null;
  return {
    reason: "room_llm_limit_reached",
    message: "AI hint limit for this room has been reached.",
    extra: {
      llm_calls_used: snapshot.llmCallsUsed,
      llm_call_limit: ctx.deps.maxLLMCallsPerRoom,
    },
  };
}

async function buildPreparedRequest(
  ctx: HintContext,
  options: { request: LLMHintRequest; previousHints: string[] },
): Promise<PreparedLLMHintRequest | null> {
  const { request } = options;
  const { problemId, hintIndex } = request.target;
  const problem = await ctx.deps.findProblem(problemId);
  if (!problem) {
    rejectHint(
      ctx,
      {
        reason: "problem_not_found",
        message: "Problem not found.",
        extra: { problem_id: problemId },
        level: "warn",
      },
      request.scope,
    );
    return null;
  }
  if (problem.source === "user_submitted" && !ctx.deps.enableImportedProblemHints) {
    rejectHint(
      ctx,
      {
        reason: "imported_problem_hints_disabled",
        message: "AI hints for imported problems are disabled.",
        extra: { problem_id: problemId },
      },
      request.scope,
    );
    return null;
  }

  const currentCode = (await ctx.deps.loadDoc(ctx.roomCode)).getText("monaco").toString();
  const messages = hintService.buildLLMMessages(
    {
      description: problem.description,
      constraints: problem.constraints,
      currentCode,
      hintLevel: Math.min(hintIndex + 1, 3),
      previousHints: options.previousHints,
    },
    ctx.deps.maxLLMPromptChars,
  );
  return { ...request, messages };
}

/** Consumes 1 per-IP LLM hint request; sends HINT_ERROR and returns true when it's rejected. */
async function isHintIpLimited(ctx: HintContext, scope: EmissionScope): Promise<boolean> {
  if (!ctx.deps.ipRateLimiter) {
    return false;
  }

  const clientIp = getClientIp(ctx.socket);
  const ipCheck = await checkRateLimit({
    limiter: ctx.deps.ipRateLimiter,
    bucket: "llm-hint",
    key: clientIp,
    limit: ctx.deps.llmCallsPerHourPerIp ?? 20,
    windowMs: 3_600_000,
    logger: ctx.logger,
    logContext: handlerLogContext(ctx.roomCode, ctx.socket),
  });
  if (!ipCheck) {
    sendHintError(
      ctx,
      {
        message: "AI hints are unavailable right now. Try again shortly.",
        stateVersion: undefined,
      },
      scope,
    );
    return true;
  }
  if (ipCheck.allowed) {
    return false;
  }

  rejectHint(
    ctx,
    {
      reason: "ip_limit_reached",
      message: `Too many hint requests. ${formatRetryAfter(ipCheck.retryAfterSeconds)}`,
      extra: { client_ip: clientIp, retry_after_seconds: ipCheck.retryAfterSeconds },
      level: "warn",
    },
    scope,
  );
  return true;
}
