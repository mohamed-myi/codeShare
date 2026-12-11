// @ts-check
import { parseLogLine } from "./server-process.mjs";

// Pino's warn and error levels.
const WARN_LEVEL = 40;
const ERROR_LEVEL = 50;
const FATAL_EVENTS = new Set(["unhandled_rejection", "uncaught_exception"]);
const PLAIN_TEXT_FAILURE = /unhandled|uncaught|\berror\b|ERR_[A-Z_]+/i;

/**
 * Events that the scenario's kill and shutdowns explain. Every other flagged one fails the run.
 * @type {ReadonlyArray<{event: string, reason: string}>}
 */
export const ALLOWED_EVENTS = [];

/**
 * Lines that show a failure: error-level entries, warnings for a failed step or an invalid
 * payload, process-level crashes, and plain-text output that looks like an error.
 * Events in `allowed` pass.
 * @param {string[]} lines
 * @param {ReadonlyArray<{event: string}>} [allowed]
 * @returns {string[]}
 */
export function unexpectedErrors(lines, allowed = ALLOWED_EVENTS) {
  const allowedEvents = new Set(allowed.map((entry) => entry.event));
  return lines.filter((line) => {
    const entry = parseLogLine(line);
    if (!entry) return PLAIN_TEXT_FAILURE.test(line);
    const event = typeof entry.event === "string" ? entry.event : "";
    if (FATAL_EVENTS.has(event)) return true;
    if (allowedEvents.has(event)) return false;
    const level = typeof entry.level === "number" ? entry.level : 0;
    return level >= ERROR_LEVEL || (level >= WARN_LEVEL && isFailedWarning(entry, event));
  });
}

/**
 * @param {Record<string, unknown>} entry
 * @param {string} event
 */
function isFailedWarning(entry, event) {
  return event.endsWith("_failed") || entry.reason === "invalid_payload";
}
