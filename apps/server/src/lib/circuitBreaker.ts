import { DependencyError } from "./dependencyError.js";

export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitBreakerOptions {
  name: string;
  failureThreshold?: number;
  resetTimeoutMs?: number;
  onStateChange?: (from: CircuitState, to: CircuitState) => void;
}

export interface CircuitBreaker {
  execute<T>(fn: () => Promise<T>): Promise<T>;
  getState(): CircuitState;
  /** True when execute() would refuse a call now: open, or half open with the trial running. */
  wouldReject(): boolean;
  reset(): void;
}

export function createCircuitBreaker(options: CircuitBreakerOptions): CircuitBreaker {
  const { name, failureThreshold = 5, resetTimeoutMs = 30_000, onStateChange } = options;

  let state: CircuitState = "closed";
  let consecutiveFailures = 0;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  // Set while the single half open trial call runs. Bumped on reset() so a stale trial can't
  // clear a newer one.
  let trialToken: object | null = null;

  function transition(to: CircuitState): void {
    const from = state;
    if (from === to) return;
    state = to;
    onStateChange?.(from, to);
  }

  function scheduleHalfOpen(): void {
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      resetTimer = null;
      transition("half_open");
    }, resetTimeoutMs);
  }

  function recordSuccess(): void {
    consecutiveFailures = 0;
    if (state === "half_open") {
      transition("closed");
    }
  }

  function recordFailure(): void {
    consecutiveFailures += 1;

    if (state === "half_open") {
      transition("open");
      scheduleHalfOpen();
      return;
    }

    if (state === "closed" && consecutiveFailures >= failureThreshold) {
      transition("open");
      scheduleHalfOpen();
    }
  }

  function wouldReject(): boolean {
    return state === "open" || (state === "half_open" && trialToken !== null);
  }

  return {
    async execute<T>(fn: () => Promise<T>): Promise<T> {
      if (wouldReject()) {
        throw new DependencyError({
          dependency: name,
          operation: "execute",
          errorType: "circuit_open",
          message: `Circuit breaker for ${name} is open. Requests are being rejected.`,
        });
      }

      const token = state === "half_open" ? {} : null;
      if (token) trialToken = token;
      const endTrial = () => {
        if (token && trialToken === token) trialToken = null;
      };

      try {
        const result = await fn();
        endTrial();
        recordSuccess();
        return result;
      } catch (error) {
        endTrial();
        recordFailure();
        throw error;
      }
    },

    wouldReject,

    getState(): CircuitState {
      return state;
    },

    reset(): void {
      if (resetTimer) {
        clearTimeout(resetTimer);
        resetTimer = null;
      }
      consecutiveFailures = 0;
      trialToken = null;
      transition("closed");
    },
  };
}
