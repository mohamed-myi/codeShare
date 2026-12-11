import type { Logger } from "pino";
import type { RoomUpkeep } from "../models/RoomStore.js";

export interface RoomTouchOptions {
  store: Pick<RoomUpkeep, "touchMany">;
  /** Rooms this instance holds Socket.io sockets or Yjs connections for. */
  heldRooms: () => readonly string[];
  /** Local cleanup for a held room that is gone from the store. */
  onRoomGone: (roomCode: string) => void;
  logger: Logger;
  intervalMs: number;
}

/** Keeps held rooms from expiring in the store. Never rejects. */
export async function touchHeldRooms(options: RoomTouchOptions): Promise<void> {
  const codes = [...options.heldRooms()];
  if (codes.length === 0) return;
  let alive: boolean[];
  try {
    alive = await options.store.touchMany(codes);
  } catch (err) {
    options.logger.warn(
      { event: "room_touch_failed", err, held_rooms: codes.length },
      "Could not refresh held rooms; the next interval tries again",
    );
    return;
  }
  codes.forEach((code, index) => {
    if (alive[index] === false) options.onRoomGone(code);
  });
}

/** Touches on an interval and skips a tick while the last one still runs. Returns a stop function. */
export function startRoomTouch(options: RoomTouchOptions): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void touchHeldRooms(options).finally(() => {
      running = false;
    });
  }, options.intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
