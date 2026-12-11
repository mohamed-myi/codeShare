// @ts-check
import { parseLogLine } from "./server-process.mjs";

// Pino's error level.
const ERROR_LEVEL = 50;
const FATAL_EVENTS = new Set(["unhandled_rejection", "uncaught_exception"]);
const PLAIN_TEXT_FAILURE = /unhandled|uncaught|\berror\b|ERR_[A-Z_]+/i;

/**
 * Error-level events that the scenario's kill and shutdowns explain. Every other one fails the run.
 * @type {ReadonlyArray<{event: string, reason: string}>}
 */
export const ALLOWED_ERROR_EVENTS = [];

/**
 * Lines that show a failure: error-level JSON entries whose event isn't allowed,
 * process-level crashes, and plain-text output that looks like an error.
 * @param {string[]} lines
 * @param {ReadonlyArray<{event: string}>} [allowed]
 * @returns {string[]}
 */
export function unexpectedErrors(lines, allowed = ALLOWED_ERROR_EVENTS) {
  const allowedEvents = new Set(allowed.map((entry) => entry.event));
  return lines.filter((line) => {
    const entry = parseLogLine(line);
    if (!entry) return PLAIN_TEXT_FAILURE.test(line);
    const event = typeof entry.event === "string" ? entry.event : "";
    if (FATAL_EVENTS.has(event)) return true;
    const level = typeof entry.level === "number" ? entry.level : 0;
    return level >= ERROR_LEVEL && !allowedEvents.has(event);
  });
}
