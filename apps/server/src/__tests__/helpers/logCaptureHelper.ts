import type { Logger } from "pino";
import { createLogger } from "../../lib/logger.js";

export interface CapturedLogs {
  logger: Logger;
  entries: Array<Record<string, unknown>>;
  /** Entries whose `event` field equals `event`. */
  byEvent(event: string): Array<Record<string, unknown>>;
  /** All entries as one string, to check that a value never reached the logs. */
  text(): string;
}

export function createCapturingLogger(): CapturedLogs {
  const lines: string[] = [];
  const entries: Array<Record<string, unknown>> = [];
  const logger = createLogger("debug", {
    environment: "test",
    stream: {
      write(line: string) {
        lines.push(line);
        entries.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  });
  return {
    logger,
    entries,
    byEvent: (event) => entries.filter((entry) => entry.event === event),
    text: () => lines.join(""),
  };
}
