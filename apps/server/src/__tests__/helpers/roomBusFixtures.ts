import type { ExecutionResult } from "@codeshare/shared";
import type { RoomEvent } from "../../lib/roomBus.js";

export const ROOM = "abc-xyz";
export const OTHER_ROOM = "def-uvw";

const runResult: ExecutionResult = {
  type: "run",
  passed: 1,
  total: 1,
  cases: [{ index: 0, passed: true, elapsedMs: 2 }],
  userStdout: "",
};
export const executionEvent: RoomEvent = { type: "execution_result", result: runResult };
export const customTestEvent: RoomEvent = {
  type: "custom_test_added",
  testCase: { input: { nums: [1, 2] }, expectedOutput: 3 },
};

export const interviewerEvents: RoomEvent[] = [
  { type: "interviewer_start" },
  { type: "interviewer_stop" },
  { type: "interviewer_end" },
  { type: "interviewer_handover" },
  { type: "interviewer_user_message", text: "I'll use a hash map.", authorName: "Cam" },
];

/** A room bus handler that records events and can wait for the next one. */
export function recorder() {
  const events: RoomEvent[] = [];
  let waiter: ((event: RoomEvent) => void) | undefined;
  return {
    events,
    handler: (event: RoomEvent) => {
      events.push(event);
      waiter?.(event);
      waiter = undefined;
    },
    /** Register before publishing. */
    next: () =>
      new Promise<RoomEvent>((resolve) => {
        waiter = resolve;
      }),
  };
}
