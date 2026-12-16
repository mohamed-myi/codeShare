import type { Difficulty } from "./enums.js";

export const HINT_LIMIT_BY_DIFFICULTY: Record<Difficulty, number> = {
  easy: 1,
  medium: 2,
  hard: 3,
};

export const ROOM_LIMITS = {
  MAX_USERS: 2,
  MAX_SUBMISSIONS: 20,
  MAX_IMPORTS: 3,
  MAX_CUSTOM_TEST_CASES: 10,
  MAX_TEST_CASE_BYTES: 10 * 1024,
} as const;

export const GLOBAL_LIMITS = {
  JUDGE0_DAILY: 100,
  IMPORTS_DAILY: 50,
} as const;

export const EXECUTION_OUTPUT_LIMITS = {
  USER_STDOUT_CHARS: 16 * 1024,
  CASE_ERROR_CHARS: 8 * 1024,
  HARNESS_PAYLOAD_CHARS: 256 * 1024,
} as const;

export const TIMEOUTS = {
  GRACE_PERIOD_MS: 5 * 60 * 1000,
  HINT_CONSENT_MS: 30 * 1000,
  JUDGE0_REQUEST_MS: 30 * 1000,
  SLOW_CASE_THRESHOLD_MS: 500,
} as const;

/** Codes on a refused `user:join` that a client acts on. */
export const JOIN_REJECTION_CODES = {
  // The seat is held by a live socket, or by an instance whose heartbeat hasn't expired yet.
  SESSION_ACTIVE: "session_active",
  ROOM_NOT_FOUND: "room_not_found",
  RATE_LIMITED: "rate_limited",
  JOIN_UNAVAILABLE: "join_unavailable",
} as const;

export const CONNECT_REFUSAL_CODES = {
  ACCESS_REQUIRED: "access_required",
  RATE_LIMITED: "rate_limited",
  UNAVAILABLE: "unavailable",
} as const;

export type JoinRejectionCode = (typeof JOIN_REJECTION_CODES)[keyof typeof JOIN_REJECTION_CODES];

export const ROOM_CODE = {
  ALPHABET: "abcdefghijklmnopqrstuvwxyz234567",
  SEGMENT_LENGTH: 3,
  SEGMENT_COUNT: 2,
  MAX_RETRIES: 5,
} as const;

export const INTERVIEWER_LIMITS = {
  MAX_INTERVENTIONS_PER_SESSION: 12,
  COOLDOWN_MS: 60 * 1000,
  MAX_USER_MESSAGE_CHARS: 1000,
  MAX_TRANSCRIPT_MESSAGES: 200,
} as const;

/** The only text sent with a RUNNER_UNAVAILABLE execution error. */
export const RUNNER_UNAVAILABLE_MESSAGE =
  "The code runner isn't available right now. Your code is safe. Try again in a minute.";

/** The author name the server sets on the AI interviewer's chat messages. */
export const INTERVIEWER_AUTHOR_NAME = "AI interviewer";

/** The range of the interview timer's target, in whole minutes. */
export const INTERVIEW_TIMER_LIMITS = {
  MIN_TARGET_MINUTES: 5,
  MAX_TARGET_MINUTES: 180,
} as const;

export const DEFAULT_TIME_LIMIT_MS = 5000;

export const SUPPORTED_LANGUAGES = ["python"] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
