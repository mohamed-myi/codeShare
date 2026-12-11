import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import { roomCodeLogFields } from "../../lib/logger.js";
import { redisErrorLogFields } from "../../lib/redis/clients.js";

export const INTERVIEWER_UNAVAILABLE =
  "The AI interviewer is unavailable right now. Try again shortly.";

/**
 * Tells each room's sockets on this instance about an outage once, and logs it once,
 * until the interviewer's store answers for the room again.
 */
export class OutageNotices {
  // Rooms last seen with a running interviewer session.
  private readonly active = new Set<string>();
  private readonly told = new Set<string>();
  private readonly logged = new Set<string>();

  constructor(private readonly options: { io: Pick<Server, "local">; logger: Logger }) {}

  /** The room store answered; a room without a session needs no notice. */
  sawRoom(roomCode: string, isActive: boolean): void {
    if (isActive) this.active.add(roomCode);
    else this.forget(roomCode);
  }

  /** The interviewer's store answered for the room, so a later outage is told again. */
  recovered(roomCode: string): void {
    this.told.delete(roomCode);
    this.logged.delete(roomCode);
  }

  knows(roomCode: string): boolean {
    return [this.active, this.told, this.logged].some((set) => set.has(roomCode));
  }

  /** A takeover step failed; rooms with a running interview hear about it. */
  failed(roomCode: string, error: unknown): void {
    if (!this.logged.has(roomCode)) {
      this.logged.add(roomCode);
      this.options.logger.warn(
        {
          event: "interviewer_takeover_failed",
          ...roomCodeLogFields(roomCode),
          ...redisErrorLogFields(error),
        },
        "Interviewer takeover failed",
      );
    }
    if (this.active.has(roomCode)) this.tell(roomCode);
  }

  /** This instance's runner for the room stopped because Redis failed. */
  runnerUnavailable(roomCode: string): void {
    this.active.add(roomCode);
    this.tell(roomCode);
  }

  /** Drops what is known about rooms outside `keep`. */
  forgetExcept(keep: ReadonlySet<string>): void {
    for (const set of [this.active, this.told, this.logged]) {
      for (const roomCode of set) if (!keep.has(roomCode)) set.delete(roomCode);
    }
  }

  forget(roomCode: string): void {
    for (const set of [this.active, this.told, this.logged]) set.delete(roomCode);
  }

  private tell(roomCode: string): void {
    if (this.told.has(roomCode)) return;
    this.told.add(roomCode);
    // Local only: with the adapter down or half up, each instance tells its own sockets.
    this.options.io.local
      .to(roomCode)
      .emit(SocketEvents.INTERVIEWER_ERROR, { message: INTERVIEWER_UNAVAILABLE });
  }
}
