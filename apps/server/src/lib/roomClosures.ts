import type { Logger } from "pino";
import type { RoomDestroySource } from "../ws/yjsDocRegistry.js";
import { roomCodeLogFields } from "./logger.js";
import type { RoomBus, RoomNotice, Unsubscribe } from "./roomBus.js";

export type { RoomDestroySource };

export type RoomDestroyListener = (roomCode: string) => void;

export interface RoomClosuresOptions {
  bus: RoomBus;
  /** This process's id, so it skips its own notices. */
  instanceId: string;
  logger: Logger;
}

/**
 * This instance's cleanup for destroyed rooms: sockets, Yjs docs, agents and timers.
 * The instance that destroys a room cleans up at once and sends a notice on the room bus;
 * the others clean up when it arrives. A lost notice is caught later by the TTL refresh, so
 * every listener must be idempotent.
 */
export class RoomClosures {
  private readonly options: RoomClosuresOptions;
  private readonly listeners = new Set<RoomDestroyListener>();
  private readonly removedListeners = new Set<RoomDestroyListener>();
  private stopListening: Unsubscribe | undefined;

  constructor(options: RoomClosuresOptions) {
    this.options = options;
  }

  readonly onRoomDestroy: RoomDestroySource = (listener) => subscribe(this.listeners, listener);

  /** Only on the instance that removed the room, for shared state that is deleted once. */
  readonly onRoomRemovedHere: RoomDestroySource = (listener) =>
    subscribe(this.removedListeners, listener);

  /** Runs every local cleanup for the room. A failing cleanup doesn't stop the others. */
  cleanUp(roomCode: string): void {
    this.runEach(this.listeners, roomCode);
  }

  /** Called after this instance removed a room. Resolves once the notice is sent or failed. */
  async announce(roomCode: string): Promise<void> {
    this.runEach(this.removedListeners, roomCode);
    this.cleanUp(roomCode);
    await this.options.bus.publishNotice({
      type: "room_destroyed",
      roomCode,
      from: this.options.instanceId,
    });
  }

  /** Starts hearing destroy notices from other instances. Rejects if the bus can't subscribe. */
  async listen(): Promise<void> {
    if (this.stopListening) return;
    this.stopListening = await this.options.bus.subscribeNotices((notice) => this.onNotice(notice));
  }

  async close(): Promise<void> {
    const stop = this.stopListening;
    this.stopListening = undefined;
    this.listeners.clear();
    this.removedListeners.clear();
    await stop?.();
  }

  private onNotice(notice: RoomNotice): void {
    if (notice.from === this.options.instanceId) return;
    this.cleanUp(notice.roomCode);
  }

  private runEach(listeners: Set<RoomDestroyListener>, roomCode: string): void {
    for (const listener of [...listeners]) {
      try {
        listener(roomCode);
      } catch (err) {
        this.options.logger.error(
          { event: "room_cleanup_failed", err, ...roomCodeLogFields(roomCode) },
          "A local cleanup for a destroyed room failed",
        );
      }
    }
  }
}

function subscribe(listeners: Set<RoomDestroyListener>, listener: RoomDestroyListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
