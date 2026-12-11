import type { Deadline, DeadlineHandler, DeadlineKind } from "../lib/deadlines/deadline.js";
import type { RoomDestroySource } from "../lib/roomClosures.js";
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
export function startRoomDeadlines(
  deps: RoomDeadlineDeps & { onRoomDestroy?: RoomDestroySource },
): void {
  deps.deadlines.start(createRoomDeadlineHandler(deps));
  // Every destroy this instance sees, the sweep's and peers' included. Cancelling twice is harmless.
  deps.onRoomDestroy?.((roomCode) => {
    void cancelRoomDeadlines(deps, roomCode);
  });
}
