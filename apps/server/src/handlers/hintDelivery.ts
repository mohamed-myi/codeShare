import type { Hint } from "@codeshare/shared";
import type { EmissionScope } from "../lib/errorEmitter.js";
import { committed } from "../lib/stateVersion.js";
import type { HintTarget } from "../models/hintRequests.js";
import {
  blockRejection,
  emitHintDelivered,
  type HintContext,
  rejectHint,
  rejectRoomGone,
  reportHintDeliveryError,
} from "./hintContext.js";
import { prepareLLMHintRequest } from "./llmHintRequest.js";
import { claimAndStreamLLMHint } from "./llmHintStream.js";

export interface HintDelivery {
  // The problem and hint index read when the request was opened or approved.
  target: HintTarget;
  // "socket" for a solo request, "room" once both users agreed to it.
  scope: EmissionScope;
}

/** Delivers a stored hint, or falls back to an LLM hint. Every path answers the client. */
export async function deliverHint(ctx: HintContext, delivery: HintDelivery): Promise<void> {
  try {
    const { problemId, hintIndex } = delivery.target;
    const hint = await ctx.deps.findStoredHint(problemId, hintIndex);
    if (hint) {
      await deliverStoredHint(ctx, { delivery, hint });
      return;
    }

    const prepared = await prepareLLMHintRequest(ctx, delivery);
    if (!prepared) {
      return;
    }
    await runLLMHintOperation(ctx, () => claimAndStreamLLMHint(ctx, prepared));
  } catch (err) {
    reportHintDeliveryError(ctx, { err, scope: delivery.scope, stateVersion: undefined });
  }
}

// Records with every limit re-checked, because the request was checked before the lookup.
async function deliverStoredHint(
  ctx: HintContext,
  options: { delivery: HintDelivery; hint: Hint },
): Promise<void> {
  const { delivery, hint } = options;
  const recording = await ctx.deps.store.update(
    ctx.roomCode,
    committed((room) => {
      const result = room.recordStoredHint({ ...delivery.target, hintText: hint.hintText });
      return result.ok ? { ok: true as const, hintsRemaining: room.hintsRemaining() } : result;
    }),
  );
  if (!recording) {
    rejectRoomGone(ctx, delivery.scope);
    return;
  }
  const { value: recorded, stateVersion } = recording;
  if (!recorded.ok) {
    rejectHint(ctx, { ...blockRejection(recorded.reason), stateVersion }, delivery.scope);
    return;
  }
  emitHintDelivered(ctx, {
    fullHint: hint.hintText,
    hintsRemaining: recorded.hintsRemaining,
    source: "stored",
    stateVersion,
    problemId: delivery.target.problemId,
  });
}

async function runLLMHintOperation(
  ctx: HintContext,
  operation: () => Promise<void>,
): Promise<void> {
  if (!ctx.deps.llmLimiter) {
    await operation();
    return;
  }
  await ctx.deps.llmLimiter.run(operation);
}
