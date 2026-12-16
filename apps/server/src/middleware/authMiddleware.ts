import crypto from "node:crypto";
import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Socket } from "socket.io";
import { roomCodeLogFields } from "../lib/logger.js";
import { runWithRequestId } from "../lib/requestContext.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";

type RoomReader = Pick<RoomStore, "get">;
type RoomMember = Room["users"][number];
type Next = (err?: Error) => void;

// Events that bypass membership check (pre-join). A leave answers a socket with no seat itself.
const BYPASS_EVENTS = new Set<string>([SocketEvents.USER_JOIN, SocketEvents.ROOM_LEAVE]);

/** Set on socket.data.leaveState while Leave room is recorded ("leaving") and after ("left"). */
export type LeaveState = "leaving" | "left";

/** True when this socket's leave is being recorded or is recorded. */
export function isLeavingRoom(socket: Socket): boolean {
  const state: unknown = socket.data.leaveState;
  return state === "leaving" || state === "left";
}

// Events that only interviewers can trigger in interview mode
const INTERVIEWER_ONLY_EVENTS = new Set<string>([
  SocketEvents.PROBLEM_SELECT,
  SocketEvents.PROBLEM_IMPORT,
  SocketEvents.EDITOR_RESET,
  SocketEvents.SOLUTION_REVEAL,
  SocketEvents.INTERVIEWER_TOGGLE,
  SocketEvents.INTERVIEWER_END,
  SocketEvents.INTERVIEW_TARGET_SET,
]);

// Events that only work in interview mode, with the reason a Collaboration room gets.
const INTERVIEW_ONLY_EVENTS = new Map<string, { reason: string; message: string }>([
  [
    SocketEvents.SOLUTION_REVEAL,
    {
      reason: "solution_reveal_outside_interview_mode",
      message: "Solutions can only be revealed in interview mode.",
    },
  ],
  [
    SocketEvents.INTERVIEW_TARGET_SET,
    {
      reason: "interview_target_outside_interview_mode",
      message: "The interview timer is only available in interview mode.",
    },
  ],
]);

// Events blocked in interview mode entirely
const BLOCKED_IN_INTERVIEW = new Set<string>([SocketEvents.HINT_REQUEST]);

// Events that require no execution in progress
const REQUIRES_NO_EXECUTION = new Set<string>([SocketEvents.CODE_RUN, SocketEvents.CODE_SUBMIT]);

const REQUIRES_SWITCHABLE_PROBLEM = new Set<string>([
  SocketEvents.PROBLEM_SELECT,
  SocketEvents.PROBLEM_IMPORT,
]);

const HINT_RESPONSE_EVENTS = new Set<string>([SocketEvents.HINT_APPROVE, SocketEvents.HINT_DENY]);

export const ROOM_UNAVAILABLE_MESSAGE = "The room is unavailable right now. Try again shortly.";
export const SEAT_RELEASED_MESSAGE = "Your connection to the room was reset. Reconnecting...";

export interface AuthMiddlewareOptions {
  logger?: Logger;
  /** This instance. A seat bound to another one belongs to a newer socket. */
  instanceId?: string;
}

interface EventCheck {
  socket: Socket;
  logger?: Logger;
  instanceId?: string;
  requestId: string;
  eventName: string;
  roomCode: string;
}

/**
 * Creates a per-event middleware factory.
 * Usage: socket.use(createAuthMiddleware(roomStore, { logger, instanceId })(socket))
 * Checks run on a snapshot. Handlers re-check state inside their own store updates.
 */
export function createAuthMiddleware(store: RoomReader, options: AuthMiddlewareOptions = {}) {
  const { logger, instanceId } = options;
  return (socket: Socket) => {
    return async (event: [string, ...unknown[]], next: Next): Promise<void> => {
      const requestId = crypto.randomUUID();
      const eventName = event[0];
      // The handler chain runs in this event's context, so its logs keep this id after awaits.
      const pass = () => {
        socket.data.requestId = requestId;
        runWithRequestId(requestId, () => next());
      };

      // First: a leaving socket must not be seated again or told its seat was reset.
      if (dropsAfterLeave(socket, eventName, { logger, requestId }, next)) {
        return;
      }
      if (BYPASS_EVENTS.has(eventName)) {
        pass();
        return;
      }

      const roomCode = socket.data.roomCode as string | undefined;
      if (!roomCode) {
        logger?.warn(
          {
            event: "socket_event_rejected",
            request_id: requestId,
            socket_id: socket.id,
            event_name: eventName,
            reason: "missing_room_code",
          },
          "Auth middleware: missing roomCode",
        );
        next(new Error("silent"));
        return;
      }

      const check: EventCheck = { socket, logger, instanceId, requestId, eventName, roomCode };
      const room = await readRoom(store, check);
      if (room === "unavailable") {
        return;
      }
      // The leave may have started while the room was read.
      if (dropsAfterLeave(socket, eventName, { logger, requestId }, next)) {
        return;
      }
      if (passesRoomChecks(check, room, next)) {
        pass();
      }
    };
  };
}

/** Drops every event but room:leave from a leaving socket, with no reply. */
function dropsAfterLeave(
  socket: Socket,
  eventName: string,
  log: { logger?: Logger; requestId: string },
  next: Next,
): boolean {
  if (eventName === SocketEvents.ROOM_LEAVE || !isLeavingRoom(socket)) {
    return false;
  }
  log.logger?.info(
    {
      event: "socket_event_rejected",
      request_id: log.requestId,
      socket_id: socket.id,
      event_name: eventName,
      ...roomCodeLogFields(socket.data.roomCode as string | undefined),
      reason: "socket_left_room",
    },
    "Auth middleware: socket left the room; event dropped",
  );
  next(new Error("silent"));
  return true;
}

/** Reads the room. On a store failure, rejects the event and returns "unavailable". */
async function readRoom(
  store: RoomReader,
  check: EventCheck,
): Promise<Room | undefined | "unavailable"> {
  try {
    return await store.get(check.roomCode);
  } catch (err) {
    check.logger?.error(
      {
        event: "socket_event_rejected",
        err,
        request_id: check.requestId,
        socket_id: check.socket.id,
        event_name: check.eventName,
        ...roomCodeLogFields(check.roomCode),
        reason: "room_store_unavailable",
      },
      "Auth middleware: room store unavailable",
    );
    if (!isLeavingRoom(check.socket))
      check.socket.emit(SocketEvents.EVENT_REJECTED, {
        event: check.eventName,
        reason: ROOM_UNAVAILABLE_MESSAGE,
      });
    return "unavailable";
  }
}

/** Returns true when the event may reach its handler. Otherwise it has already been rejected. */
function passesRoomChecks(check: EventCheck, room: Room | undefined, next: Next): boolean {
  const { logger, requestId, socket, eventName, roomCode } = check;
  if (!room) {
    logger?.warn(
      {
        event: "socket_event_rejected",
        request_id: requestId,
        socket_id: socket.id,
        event_name: eventName,
        ...roomCodeLogFields(roomCode),
        reason: "room_not_found",
      },
      "Auth middleware: room not found",
    );
    next(new Error("silent"));
    return false;
  }

  const user = room.users.find((u) => u.socketId === socket.id);
  if (!user || isBoundElsewhere(user, check.instanceId)) {
    // Seated once but no longer: a peer released it. A new connection takes the seat back.
    if (socket.rooms.has(roomCode)) {
      reconnectForSeat(check);
      return false;
    }
    logger?.warn(
      {
        event: "socket_event_rejected",
        request_id: requestId,
        socket_id: socket.id,
        event_name: eventName,
        ...roomCodeLogFields(roomCode),
        reason: "user_not_in_room",
      },
      "Auth middleware: user not in room",
    );
    next(new Error("silent"));
    return false;
  }

  return passesRoleChecks(check, room, user) && passesStateChecks(check, room, user);
}

function isBoundElsewhere(user: RoomMember, instanceId: string | undefined): boolean {
  if (instanceId === undefined || user.connectedInstanceId === null) return false;
  return user.connectedInstanceId !== instanceId;
}

/** Closes only the transport, so the client reconnects and rejoins with its reconnect token. */
function reconnectForSeat(check: EventCheck): void {
  const { logger, requestId, socket, eventName, roomCode } = check;
  logger?.warn(
    {
      event: "socket_event_rejected",
      request_id: requestId,
      socket_id: socket.id,
      event_name: eventName,
      ...roomCodeLogFields(roomCode),
      reason: "seat_released",
    },
    "Auth middleware: seat released; closing the transport so the client rejoins",
  );
  reject(check, SEAT_RELEASED_MESSAGE);
  socket.conn.close();
}

function passesRoleChecks(check: EventCheck, room: Room, user: RoomMember): boolean {
  const { logger, requestId, socket, eventName, roomCode } = check;
  const interviewOnly = INTERVIEW_ONLY_EVENTS.get(eventName);
  if (interviewOnly && room.mode !== "interview") {
    logger?.info(
      {
        event: "socket_event_rejected",
        request_id: requestId,
        socket_id: socket.id,
        event_name: eventName,
        ...roomCodeLogFields(roomCode),
        reason: interviewOnly.reason,
      },
      "Auth middleware: interview-only event outside interview mode",
    );
    reject(check, interviewOnly.message);
    return false;
  }

  if (room.mode !== "interview") {
    return true;
  }

  if (INTERVIEWER_ONLY_EVENTS.has(eventName) && user.role !== "interviewer") {
    logger?.info(
      {
        event: "socket_event_rejected",
        request_id: requestId,
        socket_id: socket.id,
        event_name: eventName,
        ...roomCodeLogFields(roomCode),
        user_id: user.id,
        role: user.role,
        reason: "interviewer_only_event",
      },
      "Auth middleware: interviewer-only event rejected",
    );
    reject(check, "Only the interviewer can perform this action.");
    return false;
  }

  if (BLOCKED_IN_INTERVIEW.has(eventName)) {
    logger?.info(
      {
        event: "socket_event_rejected",
        request_id: requestId,
        socket_id: socket.id,
        event_name: eventName,
        ...roomCodeLogFields(roomCode),
        reason: "blocked_in_interview_mode",
      },
      "Auth middleware: blocked in interview mode",
    );
    reject(check, "Hints are not available in interview mode.");
    return false;
  }
  return true;
}

function passesStateChecks(check: EventCheck, room: Room, user: RoomMember): boolean {
  const { eventName } = check;
  if (REQUIRES_NO_EXECUTION.has(eventName)) {
    const result = room.canExecute();
    if (!result.allowed) {
      reject(check, result.reason as string);
      return false;
    }
  }

  if (REQUIRES_SWITCHABLE_PROBLEM.has(eventName)) {
    const result = room.canSwitchProblem();
    if (!result.allowed) {
      reject(check, result.reason as string);
      return false;
    }
  }

  if (HINT_RESPONSE_EVENTS.has(eventName)) {
    if (!room.pendingHintRequest) {
      reject(check, "No hint request is pending.");
      return false;
    }
    if (room.pendingHintRequest.requestedBy === user.id) {
      reject(check, "Only the other participant can respond to a hint request.");
      return false;
    }
  }
  return true;
}

function reject(check: EventCheck, reason: string): void {
  check.socket.emit(SocketEvents.EVENT_REJECTED, { event: check.eventName, reason });
}
