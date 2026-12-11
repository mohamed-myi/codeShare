import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { LOG_SERVICES } from "@codeshare/shared";
import pino from "pino";
import { currentRequestId } from "./requestContext.js";

const require = createRequire(import.meta.url);
const REDACTED = "[REDACTED]";
const DEFAULT_LOG_DIR = "logs";

const REDACTION_PATHS = [
  "authorization",
  "headers.authorization",
  "headers.cookie",
  "headers.set-cookie",
  "headers.x-rapidapi-key",
  "cookie",
  "set-cookie",
  "apiKey",
  "api_key",
  "token",
  "reconnectToken",
  "reconnect_token",
  "previousReconnectToken",
  "yjsToken",
  "yjs_token",
  "sourceCode",
  "source_code",
  "prompt",
];

const CLOUD_LOGGING_SEVERITY: Record<string, string> = {
  trace: "DEBUG",
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
  fatal: "CRITICAL",
};
const ERROR_REPORTING_SERVICE = "codeshare";

export interface CreateLoggerOptions {
  environment?: string;
  service?: string;
  /** Reported as serviceContext.version on production error entries. */
  appVersion?: string;
  stream?: pino.DestinationStream;
  logDir?: string;
  enablePretty?: boolean;
  enableFileLogging?: boolean;
}

interface ServiceContext {
  service: string;
  version?: string;
}

export interface BootstrapLogContext {
  environment?: string;
  event: string;
  level: "error" | "warn" | "info";
  [key: string]: unknown;
}

export function createLogger(level: string, options: CreateLoggerOptions = {}): pino.Logger {
  const environment = options.environment ?? process.env.NODE_ENV ?? "development";
  const service = options.service ?? LOG_SERVICES.SERVER;
  const destination = buildDestination(environment, service, options);

  return pino(
    {
      level,
      base: {
        service,
        environment,
      },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: {
        paths: REDACTION_PATHS,
        censor: REDACTED,
      },
      ...(environment === "production" ? cloudLoggingOptions(options.appVersion) : {}),
    },
    destination,
  );
}

function cloudLoggingOptions(appVersion: string | undefined): pino.LoggerOptions {
  const serviceContext: ServiceContext = appVersion
    ? { service: ERROR_REPORTING_SERVICE, version: appVersion }
    : { service: ERROR_REPORTING_SERVICE };

  return {
    messageKey: "message",
    formatters: {
      level: (label, number) => ({
        severity: CLOUD_LOGGING_SEVERITY[label] ?? "DEFAULT",
        level: number,
      }),
    },
    mixin: createErrorReportingMixin(serviceContext),
  };
}

// Error Reporting reads a V8 stack from stack_trace without needing @type.
function createErrorReportingMixin(
  serviceContext: ServiceContext,
): NonNullable<pino.LoggerOptions["mixin"]> {
  return (mergeObject, level) => {
    if (level < pino.levels.values.error || !("err" in mergeObject)) {
      return {};
    }

    const { err } = mergeObject;
    if (!(err instanceof Error) || typeof err.stack !== "string") {
      return {};
    }

    return { stack_trace: err.stack, serviceContext };
  };
}

export function buildBootstrapLogEntry(context: BootstrapLogContext): Record<string, unknown> {
  const environment = context.environment ?? process.env.NODE_ENV ?? "development";
  const { level, ...rest } = context;
  return {
    timestamp: new Date().toISOString(),
    ...rest,
    level,
    ...(environment === "production" ? { severity: CLOUD_LOGGING_SEVERITY[level] } : {}),
    service: LOG_SERVICES.SERVER,
    environment,
  };
}

export function writeBootstrapLog(context: BootstrapLogContext): void {
  process.stderr.write(`${JSON.stringify(buildBootstrapLogEntry(context))}\n`);
}

export function roomCodeLogFields(
  roomCode: string | null | undefined,
  environment = process.env.NODE_ENV ?? "development",
): Record<string, string> {
  if (!roomCode) {
    return {};
  }

  if (environment === "development") {
    return { room_code: roomCode };
  }

  return {
    room_code_hash: crypto.createHash("sha256").update(roomCode).digest("hex").slice(0, 16),
  };
}

export function requestIdLogField(socket: {
  data: Record<string, unknown>;
}): Record<string, string> {
  // socket.data holds the latest event's id, so it's only a fallback outside an event.
  const id = currentRequestId() ?? socket.data.requestId;
  return typeof id === "string" ? { request_id: id } : {};
}

function buildDestination(
  environment: string,
  service: string,
  options: CreateLoggerOptions,
): pino.DestinationStream {
  if (options.stream) {
    return options.stream;
  }

  const streams: pino.StreamEntry[] = [];
  const enablePretty = options.enablePretty ?? environment === "development";
  const enableFileLogging = options.enableFileLogging ?? environment === "development";

  if (enablePretty) {
    const prettyStream = resolvePrettyStream();
    if (prettyStream) {
      streams.push({ stream: prettyStream });
    }
  }

  if (enableFileLogging) {
    streams.push({
      stream: pino.destination({
        dest: resolveDailyLogPath(service, options.logDir ?? DEFAULT_LOG_DIR),
        mkdir: true,
        sync: false,
      }),
    });
  }

  if (streams.length === 0) {
    streams.push({ stream: pino.destination(1) });
  }

  return pino.multistream(streams);
}

function resolvePrettyStream(): NodeJS.WritableStream | null {
  try {
    const createPretty = require("pino-pretty") as (
      options: Record<string, unknown>,
    ) => NodeJS.WritableStream;
    return createPretty({
      colorize: true,
      translateTime: "SYS:standard",
      ignore: "pid,hostname",
    });
  } catch {
    return null;
  }
}

function resolveDailyLogPath(service: string, logDir: string): string {
  const date = new Date().toISOString().slice(0, 10);
  const serviceDir = path.join(logDir, service);
  fs.mkdirSync(serviceDir, { recursive: true });
  return path.join(serviceDir, `${date}.jsonl`);
}
