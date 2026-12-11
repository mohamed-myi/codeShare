/** Raised when Redis doesn't answer a call in time. */
export class RedisDeadlineError extends Error {
  override readonly name = "RedisDeadlineError";
  readonly operation: string;
  readonly timeoutMs: number;

  constructor(operation: string, timeoutMs: number) {
    super(`Redis ${operation} got no reply within ${timeoutMs}ms`);
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}

export interface DeadlineOptions {
  /** Command or step name, used in the error. */
  operation: string;
  timeoutMs: number;
}

/**
 * Settles like the promise, or rejects with RedisDeadlineError once the time is up.
 * Every Redis call goes through this, because node-redis doesn't time out a written command.
 * A deadline error means the outcome is unknown: the command may still run on Redis later.
 */
export async function withDeadline<T>(promise: Promise<T>, options: DeadlineOptions): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new RedisDeadlineError(options.operation, options.timeoutMs)),
      options.timeoutMs,
    );
    timer.unref();
  });
  try {
    // Only frees the caller: a stuck command stays queued on the client until Redis replies.
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
