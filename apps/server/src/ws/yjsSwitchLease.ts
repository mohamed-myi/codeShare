import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import { roomCodeLogFields } from "../lib/logger.js";
import { redisErrorLogFields } from "../lib/redis/clients.js";
import type { YjsSnapshotStore } from "../lib/redis/yjsSnapshotStore.js";
import { DocUnavailableError } from "./roomDocs.js";

const LEASE_RETRY_MS = 25;

export interface SwitchLeaseOptions {
  store: YjsSnapshotStore;
  logger: Logger;
  waitMs: number;
}

/** Lets one instance at a time replace a room's text. */
export class SwitchLease {
  constructor(private readonly options: SwitchLeaseOptions) {}

  async run(roomCode: string, critical: () => Promise<void>): Promise<void> {
    const token = randomUUID();
    await this.acquire(roomCode, token);
    try {
      await critical();
    } finally {
      await this.release(roomCode, token);
    }
  }

  private async acquire(roomCode: string, token: string): Promise<void> {
    const giveUpAt = Date.now() + this.options.waitMs;
    for (;;) {
      try {
        if (await this.options.store.acquireLease(roomCode, token)) return;
      } catch (error) {
        // The SET may still land later; a release by token after it is safe.
        void this.release(roomCode, token);
        throw new DocUnavailableError("lease_unavailable", { cause: error });
      }
      if (Date.now() >= giveUpAt) throw new DocUnavailableError("lease_unavailable");
      await new Promise<void>((resolve) => setTimeout(resolve, LEASE_RETRY_MS).unref());
    }
  }

  private async release(roomCode: string, token: string): Promise<void> {
    try {
      await this.options.store.releaseLease(roomCode, token);
    } catch (error) {
      this.options.logger.warn(
        {
          event: "yjs_switch_lease_release_failed",
          ...roomCodeLogFields(roomCode),
          ...redisErrorLogFields(error),
        },
        "Yjs switch lease release failed; it expires on its own",
      );
    }
  }
}
