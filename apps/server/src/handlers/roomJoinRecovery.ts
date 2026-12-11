import { handlerLogContext } from "../lib/handlerContext.js";
import {
  type DroppedJoin,
  type JoinOutcome,
  type JoinView,
  releaseDroppedJoin,
} from "../models/roomLifecycle.js";
import { cancelGraceTimer, scheduleGraceExpiry } from "./roomDisconnectHandler.js";
import type { RoomHandlerContext } from "./roomHandlerCore.js";

// Recovery from sockets that closed without a clean release.

const LIVE_SOCKETS_TIMEOUT_MS = 1_000;

export interface SeatedJoin {
  outcome: Extract<JoinOutcome, JoinView>;
  // The reconnect token the client sent, if it was well formed.
  presentedToken: string | null;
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
  const fields = { ...handlerLogContext(roomCode, context.socket), user_id: drop.userId };
  try {
    const result = await context.store.update(roomCode, (room) => releaseDroppedJoin(room, drop));
    if (result?.kind === "removed") {
      cancelGraceTimer(roomCode, drop.userId);
    }
    if (result?.kind === "released") {
      scheduleGraceExpiry(context, { roomCode, userId: drop.userId });
    }
    context.logger.info(
      { event: "room_join_dropped", ...fields, join_kind: drop.kind, result: result?.kind },
      "Undid a join whose socket closed mid-join",
    );
  } catch (err) {
    context.logger.error(
      { event: "room_join_drop_failed", err, ...fields, join_kind: drop.kind },
      "Failed to undo a join whose socket closed mid-join",
    );
  }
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
