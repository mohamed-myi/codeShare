import { handlerLogContext } from "../lib/handlerContext.js";
import {
  type DroppedJoin,
  type DropRelease,
  type JoinOutcome,
  type JoinView,
  releaseDroppedJoin,
} from "../models/roomLifecycle.js";
import { scheduleReleaseRetry } from "./releaseRetries.js";
import { armGraceExpiry, cancelGraceExpiry } from "./roomDisconnectHandler.js";
import type { RoomHandlerContext } from "./roomHandlerCore.js";

// Recovery from sockets that closed without a clean release.

const LIVE_SOCKETS_TIMEOUT_MS = 1_000;

export interface SeatedJoin {
  outcome: Extract<JoinOutcome, JoinView>;
  // The reconnect token the client sent, if it was well formed.
  presentedToken: string | null;
}

interface JoinUndo {
  roomCode: string;
  drop: DroppedJoin;
  attempt: number;
}

/** Ids of the sockets in the room, or null when the adapter fails or is too slow. */
export async function fetchLiveSocketIds(
  context: RoomHandlerContext,
  roomCode: string,
): Promise<string[] | null> {
  const logUnknown = (reason: string, err?: unknown) => {
    context.logger.warn(
      {
        event: "room_live_sockets_unavailable",
        err,
        socket_id: context.socket.id,
        ...handlerLogContext(roomCode, context.socket),
        reason,
      },
      "Could not list the room's sockets; no seat will be reclaimed",
    );
    return null;
  };
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(logUnknown("timeout")), LIVE_SOCKETS_TIMEOUT_MS);
  });
  const fetched = context.io
    .in(roomCode)
    .fetchSockets()
    .then(
      (sockets) => sockets.map((socket) => socket.id),
      (err: unknown) => logUnknown("adapter_error", err),
    );
  try {
    return await Promise.race([fetched, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** Undoes a join whose socket closed before the client got its token. */
export async function undoDroppedJoin(
  context: RoomHandlerContext,
  roomCode: string,
  seated: SeatedJoin,
): Promise<void> {
  const drop = toDroppedJoin(seated);
  if (!drop) {
    // The socket was seated before this join, so its own disconnect releases it.
    return;
  }
  await runUndo(context, { roomCode, drop, attempt: 0 });
}

async function runUndo(context: RoomHandlerContext, undo: JoinUndo): Promise<void> {
  const { roomCode, drop } = undo;
  const fields = {
    ...handlerLogContext(roomCode, context.socket),
    user_id: drop.userId,
    join_kind: drop.kind,
    attempt: undo.attempt + 1,
  };
  let result: DropRelease | undefined;
  try {
    // A retry is safe: once committed, the issued token no longer matches and nothing changes.
    result = await context.store.update(roomCode, (room) => releaseDroppedJoin(room, drop));
  } catch (err) {
    retryUndo(context, undo, { err, ...fields });
    return;
  }
  context.logger.info(
    { event: "room_join_dropped", ...fields, result: result?.kind },
    "Undid a join whose socket closed mid-join",
  );
  if (result?.kind === "removed") {
    await cancelGraceExpiry(context, roomCode, drop.userId);
  }
  if (result?.kind === "released") {
    const grace = { roomCode, userId: drop.userId, dueAt: result.graceEndsAtMs, attempt: 0 };
    await armGraceExpiry(context, grace);
  }
}

function retryUndo(
  context: RoomHandlerContext,
  undo: JoinUndo,
  fields: Record<string, unknown>,
): void {
  const delayMs = scheduleReleaseRetry(
    context.deps.timers,
    { roomCode: undo.roomCode, key: `drop:${context.socket.id}`, attempt: undo.attempt },
    () => {
      void runUndo(context, { ...undo, attempt: undo.attempt + 1 });
    },
  );
  if (delayMs === null) {
    context.logger.error(
      { event: "room_join_drop_retries_exhausted", ...fields },
      "Gave up undoing a join whose socket closed mid-join",
    );
    return;
  }
  context.logger.warn(
    { event: "room_join_drop_failed", ...fields, retry_in_ms: delayMs },
    "Failed to undo a join whose socket closed mid-join; retrying",
  );
}

function toDroppedJoin({ outcome, presentedToken }: SeatedJoin): DroppedJoin | null {
  const issued = { userId: outcome.user.id, issuedToken: outcome.user.reconnectToken };
  if (outcome.kind === "joined") {
    return { kind: "joined", ...issued };
  }
  if (outcome.kind === "reconnected" && presentedToken) {
    return { kind: "reconnected", ...issued, presentedToken, nowMs: Date.now() };
  }
  return null;
}
