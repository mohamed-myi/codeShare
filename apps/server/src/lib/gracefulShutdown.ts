import type http from "node:http";
import type { Logger } from "pino";
import type { Server as SocketIOServer } from "socket.io";
import type { WebSocketServer } from "ws";

export interface ShutdownDeps {
  httpServer: http.Server;
  io: SocketIOServer;
  wss: WebSocketServer;
  logger: Logger;
  /** Flushes and closes shared docs. Runs while clients are still connected and Redis is open. */
  destroyAllDocs: () => Promise<void> | void;
  resetRooms: () => void | Promise<void>;
  closePool: () => Promise<void>;
  stopBackgroundTasks?: () => void;
  /** Releases this instance's users in shared rooms, while deadlines can still be scheduled. */
  releaseUsers?: () => Promise<void>;
  /** Runs before the servers close, so running handlers can still emit and use Redis. */
  stopDeadlines?: () => Promise<void>;
  /** Saves interviewer state and frees its leases while Redis is open, so others take over. */
  stopInterviewers?: () => Promise<void>;
  /** Waits for the disconnect cleanup that closing Socket.io starts, before the stores close. */
  drainDisconnects?: () => Promise<void>;
  closeReliabilityStore?: () => Promise<void>;
  /** Runs last: Socket.io and the stores use the Redis clients until then. */
  closeRedis?: () => Promise<void>;
  forceTimeoutMs?: number;
}

export interface GracefulShutdownResult {
  shutdown: () => Promise<void>;
  isShuttingDown: () => boolean;
}

/** Cloud Run sends SIGKILL 10s after SIGTERM, so the whole shutdown ends sooner. */
export const SHUTDOWN_BUDGET_MS = 8_000;

/** Each step's bound, in run order. Their sum stays under the budget. */
export const SHUTDOWN_STEP_BOUNDS_MS = {
  stopBackgroundTasks: 200,
  releaseUsers: 1_500,
  stopDeadlines: 500,
  // Runners stop in parallel; a lease not released in time expires after its 15s TTL.
  stopInterviewers: 1_000,
  destroyAllDocs: 1_200,
  "wss.close": 200,
  "io.close": 200,
  drainDisconnects: 1_000,
  "httpServer.close": 300,
  resetRooms: 500,
  closePool: 500,
  closeReliabilityStore: 300,
  closeRedis: 500,
} as const;

type ShutdownStep = keyof typeof SHUTDOWN_STEP_BOUNDS_MS;

export function createGracefulShutdown(deps: ShutdownDeps): GracefulShutdownResult {
  const forceTimeoutMs = deps.forceTimeoutMs ?? SHUTDOWN_BUDGET_MS;
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;

  async function shutdown(): Promise<void> {
    if (shuttingDown) {
      return shutdownPromise ?? Promise.resolve();
    }
    shuttingDown = true;

    shutdownPromise = executeShutdown();
    return shutdownPromise;
  }

  async function executeShutdown(): Promise<void> {
    deps.logger.info({ event: "graceful_shutdown_started" });
    const forceTimer = setTimeout(() => {
      deps.logger.error({ event: "graceful_shutdown_force_exit" });
      process.exit(1);
    }, forceTimeoutMs);
    if (typeof forceTimer.unref === "function") {
      forceTimer.unref();
    }

    await safeStep(
      "stopBackgroundTasks",
      async () => deps.stopBackgroundTasks?.(),
      Boolean(deps.stopBackgroundTasks),
    );
    await safeStep(
      "releaseUsers",
      () => deps.releaseUsers?.() ?? Promise.resolve(),
      Boolean(deps.releaseUsers),
    );
    await safeStep(
      "stopDeadlines",
      () => deps.stopDeadlines?.() ?? Promise.resolve(),
      Boolean(deps.stopDeadlines),
    );
    await safeStep(
      "stopInterviewers",
      () => deps.stopInterviewers?.() ?? Promise.resolve(),
      Boolean(deps.stopInterviewers),
    );
    await closeServers();
    await closeStores();

    clearTimeout(forceTimer);
    deps.logger.info({ event: "graceful_shutdown_complete" });
  }

  async function closeServers(): Promise<void> {
    // Only started here: open sockets, upgraded WebSockets included, keep it pending.
    const httpClosed = new Promise<void>((resolve) => {
      deps.httpServer.close(() => resolve());
    });
    httpClosed.catch(() => undefined);

    await safeStep("destroyAllDocs", async () => {
      await deps.destroyAllDocs();
    });
    await safeStep("wss.close", () => closeWebSockets(deps.wss));
    await safeStep(
      "io.close",
      () =>
        new Promise<void>((resolve) => {
          deps.io.close(() => resolve());
        }),
    );
    await safeStep(
      "drainDisconnects",
      () => deps.drainDisconnects?.() ?? Promise.resolve(),
      Boolean(deps.drainDisconnects),
    );
    await safeStep("httpServer.close", () => httpClosed);
  }

  async function closeStores(): Promise<void> {
    await safeStep("resetRooms", async () => deps.resetRooms());
    await safeStep("closePool", () => deps.closePool());
    await safeStep(
      "closeReliabilityStore",
      () => deps.closeReliabilityStore?.() ?? Promise.resolve(),
      Boolean(deps.closeReliabilityStore),
    );
    await safeStep(
      "closeRedis",
      () => deps.closeRedis?.() ?? Promise.resolve(),
      Boolean(deps.closeRedis),
    );
  }

  async function safeStep(
    name: ShutdownStep,
    fn: () => Promise<void>,
    shouldRun = true,
  ): Promise<void> {
    if (!shouldRun) {
      return;
    }
    try {
      await withStepTimeout(fn(), SHUTDOWN_STEP_BOUNDS_MS[name]);
    } catch (error) {
      deps.logger.error(
        { event: "graceful_shutdown_step_failed", step: name, err: error },
        `Shutdown step "${name}" failed`,
      );
    }
  }

  return {
    shutdown,
    isShuttingDown: () => shuttingDown,
  };
}

/** Closes the WebSocket server, ending sockets that no doc closed, such as ones still loading. */
function closeWebSockets(wss: WebSocketServer): Promise<void> {
  for (const client of wss.clients) client.terminate();
  return new Promise<void>((resolve) => {
    wss.close(() => resolve());
  });
}

async function withStepTimeout(work: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function registerProcessErrorHandlers(logger: Logger, shutdown: () => Promise<void>): void {
  process.on("uncaughtException", (error: Error) => {
    logger.fatal({ event: "uncaught_exception", err: error });
    shutdown().finally(() => process.exit(1));
  });

  process.on("unhandledRejection", (reason: unknown) => {
    logger.fatal({ event: "unhandled_rejection", err: reason });
    shutdown().finally(() => process.exit(1));
  });
}
