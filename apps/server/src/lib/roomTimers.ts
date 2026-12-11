import { normalizeRoomCode } from "./roomCode.js";

/**
 * Timers this instance keeps for rooms, such as grace periods and release retries.
 * They live in the process, not on the stored room, and die with it.
 */
export class RoomTimers {
  private readonly rooms = new Map<string, Map<string, NodeJS.Timeout>>();

  /** Starts the timer for this key, replacing one that is already running. */
  set(roomCode: string, key: string, delayMs: number, run: () => void): void {
    const code = normalizeRoomCode(roomCode);
    this.clear(code, key);
    const timer = setTimeout(() => {
      this.forget(code, key, timer);
      run();
    }, delayMs);
    const timers = this.rooms.get(code) ?? new Map<string, NodeJS.Timeout>();
    timers.set(key, timer);
    this.rooms.set(code, timers);
  }

  clear(roomCode: string, key: string): void {
    const code = normalizeRoomCode(roomCode);
    const timer = this.rooms.get(code)?.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.forget(code, key, timer);
  }

  clearRoom(roomCode: string): void {
    const code = normalizeRoomCode(roomCode);
    for (const timer of this.rooms.get(code)?.values() ?? []) clearTimeout(timer);
    this.rooms.delete(code);
  }

  pendingCount(roomCode: string): number {
    return this.rooms.get(normalizeRoomCode(roomCode))?.size ?? 0;
  }

  clearAll(): void {
    for (const code of [...this.rooms.keys()]) this.clearRoom(code);
  }

  private forget(code: string, key: string, timer: NodeJS.Timeout): void {
    const timers = this.rooms.get(code);
    if (timers?.get(key) !== timer) return;
    timers.delete(key);
    if (timers.size === 0) this.rooms.delete(code);
  }
}
