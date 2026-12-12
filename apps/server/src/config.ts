import { GLOBAL_LIMITS, ROOM_LIMITS, TIMEOUTS } from "@codeshare/shared";
import { z } from "zod";
import { writeBootstrapLog } from "./lib/logger.js";
import { isRedisUrlAllowedInProduction } from "./lib/redis/urlPolicy.js";

const optionalSecretSchema = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

// Visible ASCII only, so the token fits in a Bearer header unchanged.
const optionalBearerTokenSchema = optionalSecretSchema.refine(
  (value) => value === undefined || /^[\x21-\x7e]{32,}$/.test(value),
  { message: "Must be at least 32 visible ASCII characters with no spaces" },
);

const optionalTrimmedStringSchema = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

const csvStringSchema = z.string().transform((value) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean),
);

const booleanFromStringSchema = z.enum(["true", "false"]).transform((value) => value === "true");

const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  JUDGE0_API_URL: z.string().url(),
  JUDGE0_API_KEY: z.string().min(1),
  JUDGE0_DAILY_LIMIT: z.coerce.number().int().positive().default(100),
  GROQ_API_KEY: optionalSecretSchema,
  GROQ_MODEL: z.string().default("llama-3.3-70b-versatile"),
  GROQ_API_URL: z.string().url().default("https://api.groq.com/openai/v1/chat/completions"),
  LEETCODE_GRAPHQL_URL: z.string().url().default("https://leetcode.com/graphql"),
  PORT: z.coerce.number().int().positive().default(3001),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  ALLOWED_ORIGINS: csvStringSchema.default(["http://localhost:5173"]),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  RATE_LIMIT_ROOM_CREATE: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_WS_CONNECT: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_JOIN: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_IMPORT: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_ACCESS_LOGIN: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_ROOM_LOOKUP: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_STATUS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_INTERVIEWER_MESSAGE: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_INTERVIEWER_TOGGLE: z.coerce.number().int().positive().default(10),
  STATE_STORE: z.enum(["memory", "redis"]).default("memory"),
  REDIS_URL: optionalSecretSchema,
  // No glob characters: the prefix is also used in key patterns.
  REDIS_KEY_PREFIX: z
    .string()
    .regex(/^[A-Za-z0-9:._-]{1,64}$/)
    .default("codeshare:"),
  REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(1_000),
  STATIC_ASSET_DIR: optionalTrimmedStringSchema,
  TRUSTED_PROXY_IPS: csvStringSchema.default([]),
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  ENABLE_PRIVATE_ACCESS: booleanFromStringSchema.default(false),
  ACCESS_SESSION_SECRET: optionalSecretSchema,
  ACCESS_SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  ACCESS_COOKIE_NAME: z.string().min(1).default("codeshare_access"),
  ACCESS_REVALIDATION_INTERVAL_MS: z.coerce.number().int().positive().default(15_000),
  ENABLE_PROBLEM_IMPORT: booleanFromStringSchema.default(false),
  ENABLE_LLM_HINT_FALLBACK: booleanFromStringSchema.default(false),
  ENABLE_IMPORTED_PROBLEM_HINTS: booleanFromStringSchema.default(false),
  MAX_SOCKET_EVENT_BYTES: z.coerce.number().int().positive().default(16_384),
  MAX_CODE_BYTES: z.coerce.number().int().positive().default(65_536),
  MAX_YJS_MESSAGE_BYTES: z.coerce.number().int().positive().default(32_768),
  MAX_YJS_DOC_BYTES: z.coerce.number().int().positive().default(65_536),
  MAX_LLM_CALLS_PER_ROOM: z.coerce.number().int().positive().default(15),
  LLM_CALLS_PER_HOUR_PER_IP: z.coerce.number().int().positive().default(20),
  LLM_DAILY_LIMIT: z.coerce.number().int().positive().default(500),
  MAX_LLM_PROMPT_CHARS: z.coerce.number().int().positive().default(12_000),
  MAX_LLM_HINT_CHARS: z.coerce.number().int().positive().default(1_500),
  MAX_ACTIVE_ROOMS: z.coerce.number().int().positive().default(500),
  ROOM_IDLE_TTL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30 * 60 * 1000),
  ROOM_SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  ROOM_GRACE_PERIOD_MS: z.coerce.number().int().positive().default(TIMEOUTS.GRACE_PERIOD_MS),
  ROOM_HINT_CONSENT_MS: z.coerce.number().int().positive().default(TIMEOUTS.HINT_CONSENT_MS),
  ROOM_HINT_COOLDOWN_MS: z.coerce.number().int().positive().default(5_000),
  ROOM_MAX_SUBMISSIONS: z.coerce.number().int().positive().default(ROOM_LIMITS.MAX_SUBMISSIONS),
  ROOM_MAX_IMPORTS: z.coerce.number().int().positive().default(ROOM_LIMITS.MAX_IMPORTS),
  ROOM_MAX_CUSTOM_TEST_CASES: z.coerce
    .number()
    .int()
    .positive()
    .default(ROOM_LIMITS.MAX_CUSTOM_TEST_CASES),
  IMPORTS_DAILY_LIMIT: z.coerce.number().int().positive().default(GLOBAL_LIMITS.IMPORTS_DAILY),
  JUDGE0_EXEC_PER_HOUR_PER_IP: z.coerce.number().int().positive().default(30),
  JUDGE0_MAX_IN_FLIGHT: z.coerce.number().int().positive().default(4),
  JUDGE0_MAX_QUEUE: z.coerce.number().int().min(0).default(20),
  IMPORT_MAX_IN_FLIGHT: z.coerce.number().int().positive().default(2),
  IMPORT_MAX_QUEUE: z.coerce.number().int().min(0).default(10),
  LLM_MAX_IN_FLIGHT: z.coerce.number().int().positive().default(2),
  LLM_MAX_QUEUE: z.coerce.number().int().min(0).default(10),
  JUDGE0_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(TIMEOUTS.JUDGE0_REQUEST_MS),
  GROQ_MAX_TOKENS: z.coerce.number().int().positive().default(512),
  GROQ_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.6),
  GROQ_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  LEETCODE_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  JUDGE0_CB_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(5),
  JUDGE0_CB_RESET_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  GROQ_CB_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(5),
  GROQ_CB_RESET_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  OPENAI_API_KEY: optionalSecretSchema,
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),
  OPENAI_API_URL: z.string().url().default("https://api.openai.com/v1/chat/completions"),
  OPENAI_MAX_TOKENS: z.coerce.number().int().positive().default(1_024),
  OPENAI_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.7),
  OPENAI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  OPENAI_CB_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(5),
  OPENAI_CB_RESET_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  ENABLE_INTERVIEWER: booleanFromStringSchema.default(true),
  INTERVIEWER_COOLDOWN_MS: z.coerce.number().int().positive().default(60_000),
  INTERVIEWER_MAX_INTERVENTIONS: z.coerce.number().int().positive().default(12),
  INTERVIEWER_DAILY_LLM_LIMIT: z.coerce.number().int().positive().default(300),
  INTERVIEWER_IDLE_STALL_MS: z.coerce.number().int().positive().default(90_000),
  INTERVIEWER_MILESTONE_PAUSE_MS: z.coerce.number().int().positive().default(8_000),
  INTERVIEWER_MAX_SCORECARDS_PER_ROOM: z.coerce.number().int().positive().default(3),
  METRICS_FLUSH_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  METRICS_AUTH_TOKEN: optionalBearerTokenSchema,
  APP_VERSION: z.string().default("dev"),
  ENABLE_LLM_TEST_GENERATION: booleanFromStringSchema.default(false),
  LLM_TEST_GENERATION_MAX_CASES: z.coerce.number().int().positive().default(12),
  LLM_TEST_GEN_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.3),
  LLM_TEST_GEN_MAX_TOKENS: z.coerce.number().int().positive().default(4096),
  LLM_VERIFY_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.1),
  LLM_VERIFY_MAX_TOKENS: z.coerce.number().int().positive().default(256),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(): Config {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    writeBootstrapLog({
      level: "error",
      event: "bootstrap_validation_failed",
      invalid_fields: result.error.issues.map((issue) => issue.path.join(".")),
      validation_errors: result.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    });
    process.exit(1);
  }

  const config = result.data;

  if (config.ENABLE_PRIVATE_ACCESS && !config.ACCESS_SESSION_SECRET) {
    rejectConfiguration(config, "ACCESS_SESSION_SECRET", "private_access_secret_missing");
  }

  if (config.STATE_STORE === "redis" && !config.REDIS_URL) {
    rejectConfiguration(config, "REDIS_URL", "redis_url_missing");
  }

  // Production Redis is reached over the internet, so the password and room data need TLS.
  if (
    config.NODE_ENV === "production" &&
    config.STATE_STORE === "redis" &&
    config.REDIS_URL &&
    !isRedisUrlAllowedInProduction(config.REDIS_URL)
  ) {
    rejectConfiguration(config, "REDIS_URL", "redis_url_cleartext");
  }

  return config;
}

/** Logs the field and reason only, never the value. */
function rejectConfiguration(config: Config, invalidField: string, reason: string): never {
  writeBootstrapLog({
    level: "error",
    event: "bootstrap_configuration_rejected",
    environment: config.NODE_ENV,
    invalid_fields: [invalidField],
    reason,
  });
  process.exit(1);
}
