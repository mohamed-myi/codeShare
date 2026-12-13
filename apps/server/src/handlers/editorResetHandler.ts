import type { ProblemDetail } from "@codeshare/shared";
import { editorResetSchema, formatRetryAfter, SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import { emitMessageEvent } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import { createStoreHandlerSession, type StoreHandlerSession } from "../lib/sessionFactory.js";
import { validatePayloadOrReject } from "../lib/validation.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import { problemService } from "../services/ProblemService.js";
import type { RoomDocs } from "../ws/roomDocs.js";

type CodeDocs = Pick<RoomDocs, "replaceText">;

const EDITOR_RESET_ATTEMPTS = 2;
const EDITOR_RESETS_PER_HOUR = 30;
const RESET_NOT_PENDING = "The editor doesn't need a reset.";
const RESET_FAILED = "The editor couldn't be reset. Try again.";
const RESET_UNAVAILABLE = "The editor can't be reset right now. Try again shortly.";

/** What a reset needs, from a problem switch or from a reset request. */
export interface EditorResetTarget {
  io: Server;
  socket: Socket;
  logger: Logger;
  roomCode: string;
  roomDocs: CodeDocs;
  store: RoomStore;
  updateRoom<R>(mutate: (room: Room) => R): Promise<R | undefined>;
}

interface EditorResetDeps {
  roomStore: RoomStore;
  roomDocs: CodeDocs;
  ipRateLimiter: RateLimitConsumer;
}

interface EditorResetContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  roomDocs: CodeDocs;
  store: RoomStore;
  ipRateLimiter: RateLimitConsumer;
}

type EditorResetSession = StoreHandlerSession<EditorResetContext>;

/** Writes the problem's starting code, retried once. Returns false when the old code stays. */
export async function resetCodeDocument(
  target: EditorResetTarget,
  detail: ProblemDetail,
): Promise<boolean> {
  for (let attempt = 1; attempt <= EDITOR_RESET_ATTEMPTS; attempt++) {
    try {
      await target.roomDocs.replaceText(target.roomCode, detail.boilerplate?.template ?? "");
      return true;
    } catch (err) {
      const fields = {
        event: "problem_boilerplate_write_failed",
        err,
        ...handlerLogContext(target.roomCode, target.socket),
        problem_id: detail.id,
        attempt,
      };
      if (attempt < EDITOR_RESET_ATTEMPTS) target.logger.warn(fields);
      else target.logger.error(fields);
    }
  }
  return false;
}

/** After a switch whose reset failed: marks the reset pending and tells the room. */
export async function markEditorResetPending(
  target: EditorResetTarget,
  problemId: string,
): Promise<void> {
  try {
    const sync = await target.updateRoom((room) => {
      // A newer switch owns the editor, and marks it itself if its own reset fails.
      if (room.problemId !== problemId) return undefined;
      room.isEditorResetPending = true;
      return room.toSyncPayload();
    });
    if (sync) target.io.to(target.roomCode).emit(SocketEvents.ROOM_SYNC, sync);
  } catch (err) {
    target.logger.error({
      event: "editor_reset_mark_failed",
      err,
      ...handlerLogContext(target.roomCode, target.socket),
      problem_id: problemId,
    });
  }
}

/** Sends the room's state, so clients drop a reset notice that a switch cleared. */
export async function broadcastRoomState(target: EditorResetTarget): Promise<void> {
  try {
    const room = await target.store.get(target.roomCode);
    if (room) target.io.to(target.roomCode).emit(SocketEvents.ROOM_SYNC, room.toSyncPayload());
  } catch (err) {
    target.logger.error({
      event: "room_sync_broadcast_failed",
      err,
      ...handlerLogContext(target.roomCode, target.socket),
    });
  }
}

function emitResetError(socket: Socket, message: string): void {
  emitMessageEvent({ socket }, SocketEvents.PROBLEM_ERROR, message);
}

function logResetRejected(session: EditorResetSession, reason: string): void {
  session.logger.info({
    event: "editor_reset_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    reason,
  });
}

async function isWithinResetLimit(session: EditorResetSession): Promise<boolean> {
  const check = await checkRateLimit({
    limiter: session.ipRateLimiter,
    bucket: "editor-reset",
    key: getClientIp(session.socket),
    limit: EDITOR_RESETS_PER_HOUR,
    windowMs: 60 * 60 * 1000,
    logger: session.logger,
    logContext: handlerLogContext(session.roomCode, session.socket),
  });
  if (!check) {
    emitResetError(session.socket, RESET_UNAVAILABLE);
    return false;
  }
  if (check.allowed) return true;
  logResetRejected(session, "rate_limited");
  emitResetError(
    session.socket,
    `Too many editor resets. ${formatRetryAfter(check.retryAfterSeconds)}`,
  );
  return false;
}

/** Resets the editor to the room's current problem, only while a reset is pending. */
async function retryEditorReset(session: EditorResetSession): Promise<void> {
  if (!(await isWithinResetLimit(session))) return;
  const problemId = session.room.problemId;
  if (!session.room.isEditorResetPending || problemId === null) {
    logResetRejected(session, "not_pending");
    emitResetError(session.socket, RESET_NOT_PENDING);
    return;
  }

  const detail = await problemService.getById(problemId);
  if (!detail || !(await resetCodeDocument(session, detail))) {
    emitResetError(session.socket, RESET_FAILED);
    return;
  }
  const sync = await session.updateRoom((room) => {
    // A switch during the reset owns the editor now, so the room can reset again to it.
    room.isEditorResetPending = room.problemId !== detail.id;
    return room.toSyncPayload();
  });
  if (sync) session.io.to(session.roomCode).emit(SocketEvents.ROOM_SYNC, sync);
  session.logger.info({
    event: "editor_reset_completed",
    ...handlerLogContext(session.roomCode, session.socket),
    problem_id: detail.id,
  });
}

async function handleEditorReset(context: EditorResetContext, data: unknown): Promise<void> {
  const session = await createStoreHandlerSession({
    socket: context.socket,
    store: context.store,
    buildContext: () => context,
  });
  if (!session) return;
  const payload = validatePayloadOrReject(session.socket, session.logger, editorResetSchema, data, {
    roomCode: session.roomCode,
    eventType: "editor_reset",
    invalidMessage: "Invalid editor reset payload.",
    onReject: (message) => emitResetError(session.socket, message),
  });
  if (payload === null) return;
  await retryEditorReset(session);
}

export function registerEditorResetHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: EditorResetDeps,
): void {
  const context: EditorResetContext = {
    io,
    socket,
    logger,
    roomDocs: deps.roomDocs,
    store: deps.roomStore,
    ipRateLimiter: deps.ipRateLimiter,
  };
  socket.on(SocketEvents.EDITOR_RESET, async (data: unknown) => {
    try {
      await handleEditorReset(context, data);
    } catch (err) {
      logger.error({
        event: "editor_reset_failed",
        err,
        ...handlerLogContext(socket.data.roomCode as string | undefined, socket),
      });
      emitResetError(socket, RESET_UNAVAILABLE);
    }
  });
}
