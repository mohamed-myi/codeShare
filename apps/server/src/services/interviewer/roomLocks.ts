/** Runs tasks for 1 room one at a time, in the order they were queued. */
export class RoomLocks {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(roomCode: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(roomCode) ?? Promise.resolve();
    const next = previous.then(task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(roomCode, settled);
    void settled.then(() => {
      if (this.tails.get(roomCode) === settled) this.tails.delete(roomCode);
    });
    return next;
  }

  /** True while a task for the room is queued or running. */
  has(roomCode: string): boolean {
    return this.tails.has(roomCode);
  }
}
