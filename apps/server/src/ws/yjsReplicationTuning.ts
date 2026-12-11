import type { Logger } from "pino";
import type { RedisClients } from "../lib/redis/clients.js";

export interface RedisReplicationTuning {
  saveDebounceMs: number;
  saveMaxDelayMs: number;
  /** How long a load waits for other instances to send edits they hold but haven't saved. */
  syncReplyTimeoutMs: number;
  /** Retry period for rooms whose publish or save failed. */
  resyncIntervalMs: number;
  awarenessTimeoutMs: number;
  /** Longer than the worst case inside the lease: a read plus every save attempt. */
  switchLeaseMs: number;
  switchLeaseWaitMs: number;
}

export interface ReplicationTestHooks {
  afterSubscribe?: (roomCode: string) => Promise<void>;
  afterSnapshotRead?: (roomCode: string) => Promise<void>;
  insideSwitchLease?: (roomCode: string) => Promise<void>;
}

export interface RedisReplicationOptions {
  clients: RedisClients;
  keyPrefix: string;
  logger: Logger;
  maxDocBytes: number;
  maxMessageBytes: number;
  snapshotTtlMs: number;
  tuning?: Partial<RedisReplicationTuning>;
  testHooks?: ReplicationTestHooks;
}

export function defaultReplicationTuning(commandTimeoutMs: number): RedisReplicationTuning {
  const switchLeaseMs = commandTimeoutMs * 12;
  return {
    saveDebounceMs: 1_000,
    saveMaxDelayMs: 5_000,
    syncReplyTimeoutMs: commandTimeoutMs,
    resyncIntervalMs: 2_000,
    awarenessTimeoutMs: 30_000,
    switchLeaseMs,
    switchLeaseWaitMs: switchLeaseMs + commandTimeoutMs,
  };
}
