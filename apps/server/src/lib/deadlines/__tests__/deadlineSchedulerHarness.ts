import type { CapturedLogs } from "../../../__tests__/helpers/logCaptureHelper.js";
import type { DeadlineScheduler } from "../deadline.js";

/** Every harness caps running handlers at this number. */
export const CONTRACT_MAX_CONCURRENT_HANDLERS = 2;
/** Every harness gives up on a handler after this long. */
export const CONTRACT_HANDLER_TIMEOUT_MS = 500;

export interface DeadlineSchedulerHarness {
  readonly scheduler: DeadlineScheduler;
  /** The scheduler's logs. */
  readonly logs: CapturedLogs;
  /** Deadlines stored and not yet completed or cancelled. */
  pendingCount(): Promise<number>;
  /** Releases what the harness opened. The scheduler is stopped first. */
  close(): Promise<void>;
}

export type HarnessRef = () => DeadlineSchedulerHarness;
