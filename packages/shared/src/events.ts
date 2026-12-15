// Socket.io event name constants
// Direction: C = Client -> Server, S = Server -> Client, A = Server -> All

export const SocketEvents = {
  // Room lifecycle
  USER_JOIN: "user:join", // C -> S
  USER_JOINED: "user:joined", // S -> C
  USER_LEFT: "user:left", // S -> A
  ROOM_FULL: "room:full", // S -> C
  ROOM_SYNC: "room:sync", // S -> C
  ROOM_CLOSED: "room:closed", // S -> C
  ROOM_LEAVE: "room:leave", // C -> S, the person pressed Leave room
  USER_DEPARTED: "user:departed", // S -> Other, a person left for good

  // Problem management
  PROBLEM_SELECT: "problem:select", // C -> S
  PROBLEM_LOADED: "problem:loaded", // S -> A
  PROBLEM_ERROR: "problem:error", // S -> A
  PROBLEM_IMPORT: "problem:import", // C -> S
  PROBLEM_IMPORT_STATUS: "problem:import:status", // S -> A
  EDITOR_RESET: "editor:reset", // C -> S

  // Code execution
  CODE_RUN: "code:run", // C -> S
  CODE_SUBMIT: "code:submit", // C -> S
  EXECUTION_STARTED: "execution:started", // S -> A
  EXECUTION_RENEWED: "execution:renewed", // S -> A
  EXECUTION_RESULT: "execution:result", // S -> A
  EXECUTION_ERROR: "execution:error", // S -> A

  // Hint system
  HINT_REQUEST: "hint:request", // C -> S
  HINT_PENDING: "hint:pending", // S -> Other
  HINT_APPROVE: "hint:approve", // C -> S
  HINT_DENY: "hint:deny", // C -> S
  HINT_DENIED: "hint:denied", // S -> Requester
  HINT_CHUNK: "hint:chunk", // S -> A
  HINT_DONE: "hint:done", // S -> A
  HINT_ERROR: "hint:error", // S -> A

  // Solution (interview mode)
  SOLUTION_REVEAL: "solution:reveal", // C -> S
  SOLUTION_REVEALED: "solution:revealed", // S -> A

  // AI interviewer agent
  INTERVIEWER_TOGGLE: "interviewer:toggle", // C -> S
  INTERVIEWER_STATE: "interviewer:state", // S -> A
  // The room's AI chat, phase and last scorecard, to the joining socket only
  INTERVIEWER_HISTORY: "interviewer:history", // S -> C
  INTERVIEWER_USER_MESSAGE: "interviewer:user:message", // C -> S
  INTERVIEWER_MESSAGE: "interviewer:message", // S -> A
  INTERVIEWER_END: "interviewer:end", // C -> S
  INTERVIEWER_ERROR: "interviewer:error", // S -> C
  SCORECARD_PENDING: "scorecard:pending", // S -> A
  SCORECARD_READY: "scorecard:ready", // S -> A

  // Interview timer
  INTERVIEW_TARGET_SET: "interview:target:set", // C -> S, the interviewer sets the target
  INTERVIEW_TARGET_CHANGED: "interview:target:changed", // S -> others, a new target was set
  INTERVIEW_ENDED: "interview:ended", // S -> A, End stopped the timer

  // Test cases
  TESTCASE_ADD: "testcase:add", // C -> S
  TESTCASE_ADDED: "testcase:added", // S -> A
  TESTCASE_ERROR: "testcase:error", // S -> C

  // Auth / validation
  EVENT_REJECTED: "event:rejected", // S -> C
  ACCESS_REQUIRED: "access:required", // S -> C

  // Yjs token rotation
  YJS_TOKEN_ROTATED: "yjs:token:rotated", // S -> A (remaining users)

  // Forward compatibility (post-MVP)
  LANGUAGE_CHANGE: "language:change", // C -> S
  LANGUAGE_CHANGED: "language:changed", // S -> A
} as const;

export type SocketEvent = (typeof SocketEvents)[keyof typeof SocketEvents];
