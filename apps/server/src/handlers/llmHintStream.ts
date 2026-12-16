import crypto from "node:crypto";
import { SocketEvents } from "@codeshare/shared";
import { dependencyErrorLogFields } from "../lib/dependencyError.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { appMetrics } from "../lib/metrics/appMetrics.js";
import { globalCounters } from "../lib/rateLimitCounters.js";
import { committed } from "../lib/stateVersion.js";
import { hintService } from "../services/HintService.js";
import {
  blockRejection,
  emitHintDelivered,
  type HintContext,
  rejectHint,
  rejectRoomGone,
  reportHintDeliveryError,
  sendHintError,
} from "./hintContext.js";
import {
  DEFAULT_LLM_DAILY_LIMIT,
  dailyLimitRejection,
  type PreparedLLMHintRequest,
} from "./llmHintRequest.js";

type GeneratedHint = { ok: true; hint: string } | { ok: false; clientMessage: string };

/**
 * Takes the claim, which re-checks every limit, then reserves quota and streams with no room
 * held. A claim update that fails throws to the caller; later failures go to the room.
 */
export async function claimAndStreamLLMHint(
  ctx: HintContext,
  prepared: PreparedLLMHintRequest,
): Promise<void> {
  const claim = crypto.randomUUID();
  const starting = await ctx.deps.store.update(
    ctx.roomCode,
    committed((room) =>
      room.startHintStream({
        ...prepared.target,
        llmCallLimit: ctx.deps.maxLLMCallsPerRoom,
        claim,
      }),
    ),
  );
  if (!starting) {
    rejectRoomGone(ctx, prepared.scope);
    return;
  }
  const start = starting.value;
  if (!start.ok) {
    const rejection = { ...blockRejection(start.reason), stateVersion: starting.stateVersion };
    rejectHint(ctx, rejection, prepared.scope);
    return;
  }

  try {
    await streamClaimedHint(ctx, { prepared, claim });
  } catch (err) {
    const stateVersion = await releaseClaimAfterError(ctx, claim);
    reportHintDeliveryError(ctx, { err, scope: "room", stateVersion });
  }
}

async function streamClaimedHint(
  ctx: HintContext,
  options: { prepared: PreparedLLMHintRequest; claim: string },
): Promise<void> {
  const { prepared, claim } = options;
  if (!(await globalCounters.reserveLLMCall(ctx.deps.llmDailyLimit ?? DEFAULT_LLM_DAILY_LIMIT))) {
    const stateVersion = await releaseClaim(ctx, claim);
    rejectHint(ctx, { ...dailyLimitRejection(ctx), stateVersion }, prepared.scope);
    return;
  }

  const outcome = await generateLLMHint(ctx, prepared);
  await finishLLMHint(ctx, { prepared, claim, outcome });
}

/** Returns the version the release committed, if the room still exists. */
async function releaseClaim(ctx: HintContext, claim: string): Promise<number | undefined> {
  const released = await ctx.deps.store.update(
    ctx.roomCode,
    committed((room) => room.finishHintStream(claim, { refundUsage: true })),
  );
  return released?.stateVersion;
}

// If this fails too, the claim goes stale after hintStreamStaleMs and can be taken over.
async function releaseClaimAfterError(
  ctx: HintContext,
  claim: string,
): Promise<number | undefined> {
  try {
    return await releaseClaim(ctx, claim);
  } catch (err) {
    ctx.logger.error({
      event: "hint_claim_release_failed",
      err,
      ...handlerLogContext(ctx.roomCode, ctx.socket),
    });
    return undefined;
  }
}

/** Releases the claim and records the hint in one update, then tells the room. */
async function finishLLMHint(
  ctx: HintContext,
  options: { prepared: PreparedLLMHintRequest; claim: string; outcome: GeneratedHint },
): Promise<void> {
  const { prepared, claim, outcome } = options;
  const finishing = await ctx.deps.store.update(
    ctx.roomCode,
    committed((room) => {
      const isOwner = room.finishHintStream(
        claim,
        outcome.ok ? { deliveredHint: outcome.hint } : { refundUsage: true },
      );
      return {
        isOwner,
        isProblemChanged: room.problemId !== prepared.target.problemId,
        hintsRemaining: room.hintsRemaining(),
      };
    }),
  );
  if (!finishing) {
    rejectRoomGone(ctx, "room");
    return;
  }
  const { value: finished, stateVersion } = finishing;
  // A stream that lost its claim keeps its reserved counts and records nothing.
  if (!finished.isOwner) {
    ctx.logger.warn({
      event: "hint_stream_claim_lost",
      ...handlerLogContext(ctx.roomCode, ctx.socket),
      delivered: outcome.ok,
    });
  }

  if (!outcome.ok) {
    sendHintError(ctx, { message: outcome.clientMessage, stateVersion }, "room");
    return;
  }
  if (!finished.isOwner && finished.isProblemChanged) {
    rejectHint(ctx, { ...blockRejection("problem_changed"), stateVersion }, "room");
    return;
  }
  emitHintDelivered(ctx, {
    fullHint: outcome.hint,
    hintsRemaining: finished.hintsRemaining,
    source: "llm",
    stateVersion,
    problemId: prepared.target.problemId,
  });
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

async function generateLLMHint(
  ctx: HintContext,
  request: PreparedLLMHintRequest,
): Promise<GeneratedHint> {
  let generatedHint = "";
  // AC-XD3b: the sent chunks stop at the maximum. Reading goes on up to 2 times the maximum,
  // so the full-solution check sees more of the model's text.
  const maxSentChars = ctx.deps.maxLLMHintChars;
  const maxAccumulateChars = maxSentChars * 2;
  let sentChars = 0;
  const groqStart = Date.now();

  try {
    for await (const chunk of ctx.deps.groqClient?.streamCompletion(request.messages) ?? []) {
      generatedHint += chunk;
      const sendable = chunk.slice(0, Math.max(maxSentChars - sentChars, 0));
      if (sendable.length > 0) {
        sentChars += sendable.length;
        ctx.io.to(ctx.roomCode).emit(SocketEvents.HINT_CHUNK, { text: sendable });
      }
      if (generatedHint.length > maxAccumulateChars) {
        break;
      }
    }

    const durationMs = Date.now() - groqStart;
    appMetrics.llmLatencyMs.record(durationMs);
    ctx.logger.info(
      {
        event: "hint_stream_completed",
        ...handlerLogContext(ctx.roomCode, ctx.socket),
        dependency: "groq",
        duration_ms: durationMs,
      },
      "Groq LLM streaming completed",
    );

    return {
      ok: true,
      hint: hintService.sanitizeLLMHint(generatedHint, ctx.deps.maxLLMHintChars),
    };
  } catch (streamErr) {
    const durationMs = Date.now() - groqStart;
    const failure = classifyHintStreamFailure(streamErr);
    ctx.logger.error(
      {
        event: "hint_stream_failed",
        err: streamErr,
        ...handlerLogContext(ctx.roomCode, ctx.socket),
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
