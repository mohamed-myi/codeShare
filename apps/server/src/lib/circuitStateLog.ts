import type { Logger } from "pino";
import type { CircuitState } from "./circuitBreaker.js";
import { recordCircuitState } from "./metrics/appMetrics.js";

/**
 * Builds a breaker `onStateChange` handler that logs `circuit_state_changed` (warning when the
 * breaker opens, info otherwise) and sets the `circuit_state_<dependency>` gauge.
 */
export function createCircuitStateLogger(
  logger: Pick<Logger, "info" | "warn">,
  dependency: string,
): (from: CircuitState, to: CircuitState) => void {
  return (from, to) => {
    const entry = {
      event: "circuit_state_changed",
      dependency,
      from_state: from,
      to_state: to,
    };
    if (to === "open") {
      logger.warn(entry, "Circuit breaker opened");
    } else {
      logger.info(entry, "Circuit breaker state changed");
    }
    recordCircuitState(dependency, to);
  };
}
