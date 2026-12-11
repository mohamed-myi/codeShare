import { roomManager } from "../models/RoomManager.js";

// In-process consent timers, keyed by request id. A later deadline scheduler replaces them.
// Each callback re-checks the request in the store, so a late or extra firing is a no-op.
const consentTimers = new Map<string, { roomCode: string; timer: NodeJS.Timeout }>();

export function setConsentTimer(options: {
  roomCode: string;
  requestId: string;
  delayMs: number;
  onFire: () => void;
}): void {
  clearConsentTimer(options.requestId);
  const timer = setTimeout(() => {
    consentTimers.delete(options.requestId);
    options.onFire();
  }, options.delayMs);
  consentTimers.set(options.requestId, { roomCode: options.roomCode, timer });
}

export function clearConsentTimer(requestId: string): void {
  const entry = consentTimers.get(requestId);
  if (!entry) return;
  clearTimeout(entry.timer);
  consentTimers.delete(requestId);
}

function clearRoomConsentTimers(roomCode: string): void {
  for (const [requestId, entry] of consentTimers) {
    if (entry.roomCode === roomCode) clearConsentTimer(requestId);
  }
}

// Registered once per process. Rooms destroyed on this instance take their timers with them.
roomManager.onDestroy(clearRoomConsentTimers);
