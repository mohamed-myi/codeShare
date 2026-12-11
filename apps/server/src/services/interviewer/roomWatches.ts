import type { RoomBus, RoomEvent, Unsubscribe } from "../../lib/roomBus.js";

type Watch = Promise<{ unsubscribe: Unsubscribe } | { error: unknown }>;

/** One bus subscription per room, shared by every caller that watches it. */
export class RoomWatches {
  private readonly watches = new Map<string, Watch>();

  constructor(
    private readonly bus: Pick<RoomBus, "subscribe">,
    private readonly onEvent: (roomCode: string, event: RoomEvent) => void,
  ) {}

  roomCodes(): string[] {
    return [...this.watches.keys()];
  }

  /** Resolves once the room's events arrive; rejects when the bus can't subscribe. */
  async watch(roomCode: string): Promise<void> {
    let watching = this.watches.get(roomCode);
    if (!watching) {
      const pending: Watch = this.bus
        .subscribe(roomCode, (event) => this.onEvent(roomCode, event))
        .then(
          (unsubscribe) => ({ unsubscribe }),
          (error: unknown) => ({ error }),
        );
      this.watches.set(roomCode, pending);
      watching = pending;
    }
    const result = await watching;
    if ("unsubscribe" in result) return;
    if (this.watches.get(roomCode) === watching) this.watches.delete(roomCode);
    throw result.error;
  }

  async unwatch(roomCode: string): Promise<void> {
    const watching = this.watches.get(roomCode);
    if (!watching) return;
    this.watches.delete(roomCode);
    const result = await watching;
    if ("unsubscribe" in result) await result.unsubscribe().catch(() => undefined);
  }
}
