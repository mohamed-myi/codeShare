import {
  decodeInterviewerState,
  encodeInterviewerState,
  type StoredInterviewerState,
} from "./interviewerState.js";

/**
 * Durable interviewer state and the lease that picks its one runner.
 *
 * Contract:
 * - A lease has one token at a time and expires unless its holder renews it.
 * - `save`, `renewLease`, `releaseLease` and `end` act only while `token` holds the lease,
 *   checked in the same step as the write. A runner that lost the lease can't write.
 * - `load` rejects with InterviewerStateInvalidError when the stored state is unusable.
 * - With Redis, a rejected call may still run later. Every write is safe to land late,
 *   because the token check runs when it lands.
 */
export interface InterviewerStore {
  /** Renews the expiry of existing history without taking a lease. */
  touchMany(codes: readonly string[]): Promise<void>;
  acquireLease(roomCode: string, token: string): Promise<boolean>;
  renewLease(roomCode: string, token: string): Promise<boolean>;
  holdsLease(roomCode: string, token: string): Promise<boolean>;
  releaseLease(roomCode: string, token: string): Promise<void>;
  load(roomCode: string): Promise<StoredInterviewerState | null>;
  save(roomCode: string, token: string, state: StoredInterviewerState): Promise<boolean>;
  /** Deletes the state and the lease while `token` holds the lease. */
  end(roomCode: string, token: string): Promise<boolean>;
  /** Deletes the state and the lease, for a room that no longer exists. */
  destroy(roomCode: string): Promise<void>;
}

export interface MemoryInterviewerStoreOptions {
  leaseTtlMs: number;
  now?: () => number;
  /** Stored text by room code; tests pass their own map to write raw values. */
  states?: Map<string, string>;
}

interface MemoryLease {
  token: string;
  expiresAt: number;
}

/** InterviewerStore for STATE_STORE=memory: one process, same encoding as Redis. */
export class MemoryInterviewerStore implements InterviewerStore {
  private readonly leases = new Map<string, MemoryLease>();
  private readonly states: Map<string, string>;
  private readonly leaseTtlMs: number;
  private readonly now: () => number;

  constructor(options: MemoryInterviewerStoreOptions) {
    this.leaseTtlMs = options.leaseTtlMs;
    this.now = options.now ?? Date.now;
    this.states = options.states ?? new Map();
  }

  async touchMany(): Promise<void> {
    // In memory, history only expires when the room is removed.
  }

  async acquireLease(roomCode: string, token: string): Promise<boolean> {
    if (this.liveLease(roomCode)) return false;
    this.leases.set(roomCode, { token, expiresAt: this.now() + this.leaseTtlMs });
    return true;
  }

  async renewLease(roomCode: string, token: string): Promise<boolean> {
    if (!this.isHeldBy(roomCode, token)) return false;
    this.leases.set(roomCode, { token, expiresAt: this.now() + this.leaseTtlMs });
    return true;
  }

  async holdsLease(roomCode: string, token: string): Promise<boolean> {
    return this.isHeldBy(roomCode, token);
  }

  async releaseLease(roomCode: string, token: string): Promise<void> {
    if (this.isHeldBy(roomCode, token)) this.leases.delete(roomCode);
  }

  async load(roomCode: string): Promise<StoredInterviewerState | null> {
    const raw = this.states.get(roomCode);
    return raw === undefined ? null : decodeInterviewerState(raw);
  }

  async save(roomCode: string, token: string, state: StoredInterviewerState): Promise<boolean> {
    const raw = encodeInterviewerState(state);
    if (!this.isHeldBy(roomCode, token)) return false;
    this.states.set(roomCode, raw);
    return true;
  }

  async end(roomCode: string, token: string): Promise<boolean> {
    if (!this.isHeldBy(roomCode, token)) return false;
    await this.destroy(roomCode);
    return true;
  }

  async destroy(roomCode: string): Promise<void> {
    this.states.delete(roomCode);
    this.leases.delete(roomCode);
  }

  private liveLease(roomCode: string): MemoryLease | undefined {
    const lease = this.leases.get(roomCode);
    return lease && lease.expiresAt > this.now() ? lease : undefined;
  }

  private isHeldBy(roomCode: string, token: string): boolean {
    return this.liveLease(roomCode)?.token === token;
  }
}
