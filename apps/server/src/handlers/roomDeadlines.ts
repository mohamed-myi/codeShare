import type { Deadline, DeadlineHandler, DeadlineKind } from "../lib/deadlines/deadline.js";
import { roomManager } from "../models/RoomManager.js";
import { cancelRoomDeadlines, type RoomDeadlineDeps } from "./deadlineContext.js";
import { expireGracePeriod } from "./graceExpiry.js";
import { expireConsentRequest } from "./hintConsentExpiry.js";

type KindHandler = (deps: RoomDeadlineDeps, deadline: Deadline) => Promise<void>;

// A Record, so a new kind without a handler fails the type check.
const KIND_HANDLERS: Record<DeadlineKind, KindHandler> = {
  grace_expiry: expireGracePeriod,
  hint_consent_timeout: expireConsentRequest,
};

export function createRoomDeadlineHandler(deps: RoomDeadlineDeps): DeadlineHandler {
  return (deadline) => KIND_HANDLERS[deadline.kind](deps, deadline);
}

/** Starts the scheduler with a handler for every kind. Call once per scheduler. */
export function startRoomDeadlines(deps: RoomDeadlineDeps): void {
  deps.deadlines.start(createRoomDeadlineHandler(deps));
  // Covers in-memory destroys, such as the idle sweep's.
  roomManager.onDestroy((roomCode) => {
    void cancelRoomDeadlines(deps, roomCode);
  });
}
