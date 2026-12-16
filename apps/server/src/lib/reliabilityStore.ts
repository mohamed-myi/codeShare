import { z } from "zod";
import { FixedWindowTable, type FixedWindowTableOptions } from "./fixedWindowTable.js";
import { withDeadline } from "./redis/deadline.js";

export type ReliabilityStoreKind = "memory" | "redis";
export type DailyQuotaResource = "judge0" | "imports" | "llm";

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface DailyQuotaReservation extends RateLimitCheckResult {
  used: number;
  limit: number;
}

export interface FixedWindowLimitOptions {
  bucket: string;
  key: string;
  limit: number;
  windowMs: number;
  now?: number;
}

export interface DailyQuotaOptions {
  resource: DailyQuotaResource;
  limit: number;
  now?: number;
}

export interface DailyUsageSnapshot {
  judge0: number;
  imports: number;
  llm: number;
}

export interface ReliabilityStoreHealth {
  available: boolean;
  kind: ReliabilityStoreKind;
  error?: string;
}

const runnerAccessSchema = z.object({
  status: z.enum(["accepting", "rejected"]),
  changedAt: z.iso.datetime(),
});
export type RunnerAccess = z.infer<typeof runnerAccessSchema>;

export interface ReliabilityStore {
  recordRunnerAccess(status: RunnerAccess["status"], now?: number): Promise<void>;
  getRunnerAccess(): Promise<RunnerAccess | null>;
  readonly kind: ReliabilityStoreKind;
  consumeFixedWindow(options: FixedWindowLimitOptions): Promise<RateLimitCheckResult>;
  reserveDailyQuota(options: DailyQuotaOptions): Promise<DailyQuotaReservation>;
  getUsageSnapshot(now?: number): Promise<DailyUsageSnapshot>;
  health(): Promise<ReliabilityStoreHealth>;
  clear(): Promise<void>;
  close(): Promise<void>;
}

type DailyCounterMap = Record<DailyQuotaResource, number>;

const DAILY_RESOURCES: DailyQuotaResource[] = ["judge0", "imports", "llm"];

function blankDailyCounters(): DailyCounterMap {
  return {
    judge0: 0,
    imports: 0,
    llm: 0,
  };
}

function utcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function msUntilNextUtcDay(now = Date.now()): number {
  const current = new Date(now);
  const nextDay = Date.UTC(
    current.getUTCFullYear(),
    current.getUTCMonth(),
    current.getUTCDate() + 1,
  );
  return Math.max(1, nextDay - now);
}

function retryAfterSeconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}

export class MemoryReliabilityStore implements ReliabilityStore {
  readonly kind = "memory" as const;

  private runnerAccess: RunnerAccess | null = null;
  private readonly fixedWindows: FixedWindowTable;
  private readonly dailyCounters = new Map<string, DailyCounterMap>();

  constructor(options: FixedWindowTableOptions = {}) {
    this.fixedWindows = new FixedWindowTable(options);
  }

  fixedWindowCount(): number {
    return this.fixedWindows.size();
  }

  async consumeFixedWindow(options: FixedWindowLimitOptions): Promise<RateLimitCheckResult> {
    return this.fixedWindows.consume(options, options.now ?? Date.now());
  }

  async reserveDailyQuota(options: DailyQuotaOptions): Promise<DailyQuotaReservation> {
    const now = options.now ?? Date.now();
    const day = utcDayKey(now);
    const counters = this.getOrCreateDailyCounters(day);
    const used = counters[options.resource];

    if (used >= options.limit) {
      return {
        allowed: false,
        retryAfterSeconds: retryAfterSeconds(msUntilNextUtcDay(now)),
        used,
        limit: options.limit,
      };
    }

    const nextUsed = used + 1;
    counters[options.resource] = nextUsed;
    return {
      allowed: true,
      retryAfterSeconds: 0,
      used: nextUsed,
      limit: options.limit,
    };
  }

  async getUsageSnapshot(now = Date.now()): Promise<DailyUsageSnapshot> {
    return { ...this.getOrCreateDailyCounters(utcDayKey(now)) };
  }

  async recordRunnerAccess(status: RunnerAccess["status"], now = Date.now()): Promise<void> {
    this.runnerAccess = { status, changedAt: new Date(now).toISOString() };
  }

  async getRunnerAccess(): Promise<RunnerAccess | null> {
    return this.runnerAccess && { ...this.runnerAccess };
  }

  async health(): Promise<ReliabilityStoreHealth> {
    return { available: true, kind: this.kind };
  }

  async clear(): Promise<void> {
    this.runnerAccess = null;
    this.fixedWindows.clear();
    this.dailyCounters.clear();
  }

  async close(): Promise<void> {
    await this.clear();
  }

  private getOrCreateDailyCounters(day: string): DailyCounterMap {
    const existing = this.dailyCounters.get(day);
    if (existing) {
      return existing;
    }

    const counters = blankDailyCounters();
    this.dailyCounters.set(day, counters);
    return counters;
  }
}

/** The part of a Redis client the store needs. */
export interface RedisCommandClient {
  sendCommand(command: string[]): Promise<unknown>;
}

export interface RedisReliabilityStoreOptions {
  /** Owned by the caller, which connects and closes it. */
  client: RedisCommandClient;
  keyPrefix: string;
  /** Longest wait for any reply; see withDeadline. */
  commandTimeoutMs: number;
}

const reserveReplySchema = z.tuple([z.number().int(), z.number().int(), z.number().int()]);
const counterReplySchema = z.string().regex(/^\d+$/).nullable();
const keysReplySchema = z.array(z.string());

const RESERVE_SCRIPT = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
local ttl = redis.call("PTTL", KEYS[1])
if current > tonumber(ARGV[1]) then
  return {0, current - 1, ttl}
end
return {1, current, ttl}
`;

export class RedisReliabilityStore implements ReliabilityStore {
  readonly kind = "redis" as const;

  private readonly client: RedisCommandClient;
  private readonly prefix: string;
  private readonly commandTimeoutMs: number;

  constructor(options: RedisReliabilityStoreOptions) {
    this.client = options.client;
    this.prefix = options.keyPrefix;
    this.commandTimeoutMs = options.commandTimeoutMs;
  }

  async consumeFixedWindow(options: FixedWindowLimitOptions): Promise<RateLimitCheckResult> {
    const now = options.now ?? Date.now();
    const windowStart = Math.floor(now / options.windowMs) * options.windowMs;
    const ttlMs = windowStart + options.windowMs - now;
    const redisKey = this.redisKey("fixed", options.bucket, options.key, String(windowStart));
    const result = await this.reserve(redisKey, options.limit, ttlMs);
    return {
      allowed: result.allowed,
      retryAfterSeconds: result.allowed ? 0 : retryAfterSeconds(result.ttlMs),
    };
  }

  async reserveDailyQuota(options: DailyQuotaOptions): Promise<DailyQuotaReservation> {
    const now = options.now ?? Date.now();
    const redisKey = this.dailyQuotaKey(options.resource, now);
    const result = await this.reserve(redisKey, options.limit, msUntilNextUtcDay(now) + 86_400_000);
    return {
      allowed: result.allowed,
      retryAfterSeconds: result.allowed ? 0 : retryAfterSeconds(result.ttlMs),
      used: result.used,
      limit: options.limit,
    };
  }

  async getUsageSnapshot(now = Date.now()): Promise<DailyUsageSnapshot> {
    const entries = await Promise.all(
      DAILY_RESOURCES.map(async (resource) => {
        const reply = await this.send(["GET", this.dailyQuotaKey(resource, now)]);
        const counter = counterReplySchema.safeParse(reply);
        return [resource, counter.success ? Number(counter.data ?? 0) : 0] as const;
      }),
    );

    return entries.reduce<DailyUsageSnapshot>((snapshot, [resource, value]) => {
      snapshot[resource] = Number.isFinite(value) ? value : 0;
      return snapshot;
    }, blankDailyCounters());
  }

  async recordRunnerAccess(status: RunnerAccess["status"], now = Date.now()): Promise<void> {
    const value = { status, changedAt: new Date(now).toISOString() };
    await this.send(["SET", this.redisKey("runner", "access"), JSON.stringify(value)]);
  }

  async getRunnerAccess(): Promise<RunnerAccess | null> {
    const reply = await this.send(["GET", this.redisKey("runner", "access")]);
    if (typeof reply !== "string") return null;
    try {
      return runnerAccessSchema.safeParse(JSON.parse(reply)).data ?? null;
    } catch {
      return null;
    }
  }

  async health(): Promise<ReliabilityStoreHealth> {
    try {
      await this.send(["PING"]);
      return { available: true, kind: this.kind };
    } catch (error) {
      return {
        available: false,
        kind: this.kind,
        error: error instanceof Error ? error.message : "Redis unavailable",
      };
    }
  }

  /** Only deletes this store's counters and runner access; other state under the prefix stays. */
  async clear(): Promise<void> {
    for (const pattern of [this.redisKey("fixed", "*"), this.redisKey("daily", "*")]) {
      const keys = keysReplySchema.safeParse(await this.send(["KEYS", pattern]));
      if (keys.success && keys.data.length > 0) {
        await this.send(["DEL", ...keys.data]);
      }
    }
    await this.send(["DEL", this.redisKey("runner", "access")]);
  }

  async close(): Promise<void> {
    // The client is shared, so its owner closes it.
  }

  /** The only path to Redis, so every command has a deadline. */
  private send(command: string[]): Promise<unknown> {
    return withDeadline(this.client.sendCommand(command), {
      operation: command[0] ?? "command",
      timeoutMs: this.commandTimeoutMs,
    });
  }

  private async reserve(
    key: string,
    limit: number,
    ttlMs: number,
  ): Promise<{ allowed: boolean; used: number; ttlMs: number }> {
    const raw = await this.send([
      "EVAL",
      RESERVE_SCRIPT,
      "1",
      key,
      String(limit),
      String(Math.max(1, ttlMs)),
    ]);

    const reply = reserveReplySchema.safeParse(raw);
    if (!reply.success) {
      throw new Error("Unexpected Redis quota response.");
    }

    const [allowed, used, ttl] = reply.data;
    return { allowed: allowed === 1, used, ttlMs: ttl > 0 ? ttl : 1 };
  }

  private dailyQuotaKey(resource: DailyQuotaResource, now: number): string {
    return this.redisKey("daily", resource, utcDayKey(now));
  }

  private redisKey(...parts: string[]): string {
    return `${this.prefix}${parts.join(":")}`;
  }
}

export type CreateReliabilityStoreOptions =
  | { kind: "memory"; logger?: FixedWindowTableOptions["logger"] }
  | ({ kind: "redis" } & RedisReliabilityStoreOptions);

export function createReliabilityStore(options: CreateReliabilityStoreOptions): ReliabilityStore {
  if (options.kind === "memory") {
    return new MemoryReliabilityStore({ logger: options.logger });
  }
  return new RedisReliabilityStore({
    client: options.client,
    keyPrefix: options.keyPrefix,
    commandTimeoutMs: options.commandTimeoutMs,
  });
}
