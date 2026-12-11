import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGracefulShutdown,
  registerProcessErrorHandlers,
  SHUTDOWN_BUDGET_MS,
  SHUTDOWN_STEP_BOUNDS_MS,
  type ShutdownDeps,
} from "../gracefulShutdown.js";
import { PendingWork } from "../pendingWork.js";

function createMockDeps(overrides?: Partial<ShutdownDeps>): ShutdownDeps {
  return {
    httpServer: { close: vi.fn((cb: () => void) => cb()) } as unknown as ShutdownDeps["httpServer"],
    io: { close: vi.fn((cb: () => void) => cb()) } as unknown as ShutdownDeps["io"],
    wss: {
      clients: new Set(),
      close: vi.fn((cb: () => void) => cb()),
    } as unknown as ShutdownDeps["wss"],
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      fatal: vi.fn(),
    } as unknown as ShutdownDeps["logger"],
    destroyAllDocs: vi.fn(),
    resetRooms: vi.fn(),
    closePool: vi.fn().mockResolvedValue(undefined),
    forceTimeoutMs: 10_000,
    ...overrides,
  };
}

describe("createGracefulShutdown", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls shutdown steps in correct order", async () => {
    const callOrder: string[] = [];
    const deps = createMockDeps({
      httpServer: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("httpServer.close");
          cb();
        }),
      } as unknown as ShutdownDeps["httpServer"],
      io: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("io.close");
          cb();
        }),
      } as unknown as ShutdownDeps["io"],
      wss: {
        clients: new Set(),
        close: vi.fn((cb: () => void) => {
          callOrder.push("wss.close");
          cb();
        }),
      } as unknown as ShutdownDeps["wss"],
      destroyAllDocs: vi.fn(() => {
        callOrder.push("destroyAllDocs");
      }),
      resetRooms: vi.fn(() => {
        callOrder.push("resetRooms");
      }),
      closePool: vi.fn(async () => {
        callOrder.push("closePool");
      }),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    // The HTTP close only starts first; open sockets would block it until the docs are flushed.
    expect(callOrder).toEqual([
      "httpServer.close",
      "destroyAllDocs",
      "wss.close",
      "io.close",
      "resetRooms",
      "closePool",
    ]);
  });

  it("flushes the docs and finishes when the HTTP server never closes", async () => {
    const deps = createMockDeps({
      httpServer: { close: vi.fn() } as unknown as ShutdownDeps["httpServer"],
      forceTimeoutMs: 10_000,
    });

    const done = createGracefulShutdown(deps).shutdown();
    await vi.advanceTimersByTimeAsync(2_500);
    await done;

    expect(deps.destroyAllDocs).toHaveBeenCalledTimes(1);
    expect(deps.closePool).toHaveBeenCalledTimes(1);
    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "graceful_shutdown_step_failed", step: "httpServer.close" }),
      expect.any(String),
    );
  });

  it("terminates WebSockets that are still open after the docs close", async () => {
    const socket = { terminate: vi.fn() };
    const deps = createMockDeps({
      wss: {
        clients: new Set([socket]),
        close: vi.fn((cb: () => void) => cb()),
      } as unknown as ShutdownDeps["wss"],
    });

    await createGracefulShutdown(deps).shutdown();

    expect(socket.terminate).toHaveBeenCalledTimes(1);
  });

  it("closes Redis last, after Socket.io and the reliability store", async () => {
    const callOrder: string[] = [];
    const deps = createMockDeps({
      io: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("io.close");
          cb();
        }),
      } as unknown as ShutdownDeps["io"],
      closeReliabilityStore: vi.fn(async () => {
        callOrder.push("closeReliabilityStore");
      }),
      closeRedis: vi.fn(async () => {
        callOrder.push("closeRedis");
      }),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(callOrder).toEqual(["io.close", "closeReliabilityStore", "closeRedis"]);
  });

  it("stops deadlines after background tasks and before the servers close", async () => {
    const callOrder: string[] = [];
    const deps = createMockDeps({
      stopBackgroundTasks: vi.fn(() => {
        callOrder.push("stopBackgroundTasks");
      }),
      stopDeadlines: vi.fn(async () => {
        callOrder.push("stopDeadlines");
      }),
      httpServer: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("httpServer.close");
          cb();
        }),
      } as unknown as ShutdownDeps["httpServer"],
      closeRedis: vi.fn(async () => {
        callOrder.push("closeRedis");
      }),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(callOrder).toEqual([
      "stopBackgroundTasks",
      "stopDeadlines",
      "httpServer.close",
      "closeRedis",
    ]);
  });

  it("releases users while deadlines can still be scheduled", async () => {
    const callOrder: string[] = [];
    const deps = createMockDeps({
      stopBackgroundTasks: vi.fn(() => {
        callOrder.push("stopBackgroundTasks");
      }),
      releaseUsers: vi.fn(async () => {
        callOrder.push("releaseUsers");
      }),
      stopDeadlines: vi.fn(async () => {
        callOrder.push("stopDeadlines");
      }),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(callOrder).toEqual(["stopBackgroundTasks", "releaseUsers", "stopDeadlines"]);
  });

  it("logs a failed release and still stops deadlines", async () => {
    const deps = createMockDeps({
      releaseUsers: vi.fn().mockRejectedValue(new Error("release failed")),
      stopDeadlines: vi.fn(async () => {}),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "graceful_shutdown_step_failed", step: "releaseUsers" }),
      expect.any(String),
    );
    expect(deps.stopDeadlines).toHaveBeenCalledTimes(1);
  });

  it("stops the interviewers after users and deadlines, before the servers and Redis close", async () => {
    const callOrder: string[] = [];
    const record = (step: string) => async () => {
      callOrder.push(step);
    };
    const deps = createMockDeps({
      releaseUsers: vi.fn(record("releaseUsers")),
      stopDeadlines: vi.fn(record("stopDeadlines")),
      stopInterviewers: vi.fn(record("stopInterviewers")),
      httpServer: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("httpServer.close");
          cb();
        }),
      } as unknown as ShutdownDeps["httpServer"],
      resetRooms: vi.fn(record("resetRooms")),
      closeRedis: vi.fn(record("closeRedis")),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(callOrder).toEqual([
      "releaseUsers",
      "stopDeadlines",
      "stopInterviewers",
      "httpServer.close",
      "resetRooms",
      "closeRedis",
    ]);
  });

  it("bounds a hung interviewer stop by its own step bound and still closes Redis", async () => {
    const deps = createMockDeps({
      stopInterviewers: vi.fn(() => new Promise<void>(() => undefined)),
      destroyAllDocs: vi.fn(async () => {}),
      closeRedis: vi.fn(async () => {}),
      forceTimeoutMs: 10_000,
    });

    const done = createGracefulShutdown(deps).shutdown();
    await vi.advanceTimersByTimeAsync(SHUTDOWN_STEP_BOUNDS_MS.stopInterviewers - 1);
    expect(deps.destroyAllDocs).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(
      SHUTDOWN_BUDGET_MS - SHUTDOWN_STEP_BOUNDS_MS.stopInterviewers,
    );
    await done;

    expect(deps.destroyAllDocs).toHaveBeenCalledTimes(1);

    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "graceful_shutdown_step_failed", step: "stopInterviewers" }),
      expect.any(String),
    );
    expect(deps.closeRedis).toHaveBeenCalledTimes(1);
  });

  it("logs a failed deadline stop and still completes", async () => {
    const deps = createMockDeps({
      stopDeadlines: vi.fn().mockRejectedValue(new Error("stop failed")),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "graceful_shutdown_step_failed", step: "stopDeadlines" }),
      expect.any(String),
    );
    expect(deps.closePool).toHaveBeenCalledTimes(1);
  });

  it("logs a failed Redis close and still completes", async () => {
    const deps = createMockDeps({
      closeRedis: vi.fn().mockRejectedValue(new Error("redis gone")),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "graceful_shutdown_step_failed", step: "closeRedis" }),
      expect.any(String),
    );
    expect(deps.logger.info).toHaveBeenCalledWith({ event: "graceful_shutdown_complete" });
  });

  it("runs every Redis-mode step once, in order, and closes Redis last", async () => {
    const callOrder: string[] = [];
    const record = (step: string) => () => {
      callOrder.push(step);
    };
    const closeWith = (step: string) => ({
      close: vi.fn((cb: () => void) => {
        callOrder.push(step);
        cb();
      }),
    });
    const deps = createMockDeps({
      httpServer: closeWith("httpServer.close") as unknown as ShutdownDeps["httpServer"],
      io: closeWith("io.close") as unknown as ShutdownDeps["io"],
      wss: {
        clients: new Set(),
        ...closeWith("wss.close"),
      } as unknown as ShutdownDeps["wss"],
      stopBackgroundTasks: vi.fn(record("stopBackgroundTasks")),
      releaseUsers: vi.fn(async () => record("releaseUsers")()),
      stopDeadlines: vi.fn(async () => record("stopDeadlines")()),
      stopInterviewers: vi.fn(async () => record("stopInterviewers")()),
      destroyAllDocs: vi.fn(record("destroyAllDocs")),
      drainDisconnects: vi.fn(async () => record("drainDisconnects")()),
      resetRooms: vi.fn(record("resetRooms")),
      closePool: vi.fn(async () => record("closePool")()),
      closeReliabilityStore: vi.fn(async () => record("closeReliabilityStore")()),
      closeRedis: vi.fn(async () => record("closeRedis")()),
    });

    await createGracefulShutdown(deps).shutdown();

    expect(callOrder).toEqual([
      "stopBackgroundTasks",
      "releaseUsers",
      "stopDeadlines",
      "stopInterviewers",
      "httpServer.close",
      "destroyAllDocs",
      "wss.close",
      "io.close",
      "drainDisconnects",
      "resetRooms",
      "closePool",
      "closeReliabilityStore",
      "closeRedis",
    ]);
    expect(deps.logger.error).not.toHaveBeenCalled();
    expect(deps.logger.info).toHaveBeenCalledWith({ event: "graceful_shutdown_complete" });
  });

  it("fits every step's bound inside an 8-second budget, before Cloud Run's 10-second kill", () => {
    const total = Object.values(SHUTDOWN_STEP_BOUNDS_MS).reduce((sum, bound) => sum + bound, 0);

    expect(Object.keys(SHUTDOWN_STEP_BOUNDS_MS)).toContain("stopInterviewers");
    expect(SHUTDOWN_BUDGET_MS).toBe(8_000);
    expect(total).toBeLessThan(SHUTDOWN_BUDGET_MS);
  });

  it("force-exits at the budget by default", () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const deps = createMockDeps({ forceTimeoutMs: undefined });

    void createGracefulShutdown(deps).shutdown();
    vi.advanceTimersByTime(SHUTDOWN_BUDGET_MS - 1);
    expect(exitSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });

  it("bounds a hung release by its own step bound and finishes before the force timer", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const deps = createMockDeps({
      releaseUsers: vi.fn(() => new Promise<void>(() => undefined)),
      stopDeadlines: vi.fn(async () => {}),
      closeRedis: vi.fn(async () => {}),
      forceTimeoutMs: undefined,
    });

    const done = createGracefulShutdown(deps).shutdown();
    await vi.advanceTimersByTimeAsync(SHUTDOWN_STEP_BOUNDS_MS.releaseUsers - 1);
    expect(deps.stopDeadlines).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BUDGET_MS);

    expect(deps.stopDeadlines).toHaveBeenCalledTimes(1);
    expect(deps.closeRedis).toHaveBeenCalledTimes(1);
    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "graceful_shutdown_step_failed", step: "releaseUsers" }),
      expect.any(String),
    );
    expect(exitSpy).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it("waits for disconnect work that io.close starts before closing the stores", async () => {
    const callOrder: string[] = [];
    const disconnects = new PendingWork();
    let settleDisconnect!: () => void;
    const deps = createMockDeps({
      io: {
        close: vi.fn((cb: () => void) => {
          // Socket.io runs disconnect listeners and calls back without waiting for their work.
          disconnects.track(
            new Promise<void>((resolve) => {
              settleDisconnect = () => {
                callOrder.push("disconnect settled");
                resolve();
              };
            }),
          );
          cb();
        }),
      } as unknown as ShutdownDeps["io"],
      drainDisconnects: () => disconnects.drain(),
      resetRooms: vi.fn(() => {
        callOrder.push("resetRooms");
      }),
      closePool: vi.fn(async () => {
        callOrder.push("closePool");
      }),
      closeRedis: vi.fn(async () => {
        callOrder.push("closeRedis");
      }),
    });

    const done = createGracefulShutdown(deps).shutdown();
    await vi.advanceTimersByTimeAsync(100);

    expect(deps.resetRooms).not.toHaveBeenCalled();
    expect(deps.closeRedis).not.toHaveBeenCalled();
    settleDisconnect();
    await done;
    expect(callOrder).toEqual(["disconnect settled", "resetRooms", "closePool", "closeRedis"]);
  });

  it("bounds disconnect work that never settles and still closes Redis", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const deps = createMockDeps({
      drainDisconnects: vi.fn(() => new Promise<void>(() => undefined)),
      closeRedis: vi.fn(async () => {}),
      forceTimeoutMs: undefined,
    });

    const done = createGracefulShutdown(deps).shutdown();
    await vi.advanceTimersByTimeAsync(SHUTDOWN_STEP_BOUNDS_MS.drainDisconnects);
    await done;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(deps.closeRedis).toHaveBeenCalledTimes(1);
    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "graceful_shutdown_step_failed", step: "drainDisconnects" }),
      expect.any(String),
    );
    expect(exitSpy).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it("httpServer.close() called before io.close()", async () => {
    const callOrder: string[] = [];
    const deps = createMockDeps({
      httpServer: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("http");
          cb();
        }),
      } as unknown as ShutdownDeps["httpServer"],
      io: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("io");
          cb();
        }),
      } as unknown as ShutdownDeps["io"],
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    const httpIdx = callOrder.indexOf("http");
    const ioIdx = callOrder.indexOf("io");
    expect(httpIdx).toBeLessThan(ioIdx);
  });

  it("pool.end() called last", async () => {
    const callOrder: string[] = [];
    const deps = createMockDeps({
      httpServer: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("http");
          cb();
        }),
      } as unknown as ShutdownDeps["httpServer"],
      io: {
        close: vi.fn((cb: () => void) => {
          callOrder.push("io");
          cb();
        }),
      } as unknown as ShutdownDeps["io"],
      wss: {
        clients: new Set(),
        close: vi.fn((cb: () => void) => {
          callOrder.push("wss");
          cb();
        }),
      } as unknown as ShutdownDeps["wss"],
      destroyAllDocs: vi.fn(() => {
        callOrder.push("docs");
      }),
      resetRooms: vi.fn(() => {
        callOrder.push("rooms");
      }),
      closePool: vi.fn(async () => {
        callOrder.push("pool");
      }),
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(callOrder[callOrder.length - 1]).toBe("pool");
  });

  it("double invocation is no-op (deps called once)", async () => {
    const deps = createMockDeps();
    const { shutdown } = createGracefulShutdown(deps);

    await Promise.all([shutdown(), shutdown()]);

    expect(deps.closePool).toHaveBeenCalledTimes(1);
  });

  it("isShuttingDown() returns true after first call", async () => {
    const deps = createMockDeps();
    const { shutdown, isShuttingDown } = createGracefulShutdown(deps);

    expect(isShuttingDown()).toBe(false);
    const p = shutdown();
    expect(isShuttingDown()).toBe(true);
    await p;
    expect(isShuttingDown()).toBe(true);
  });

  it("continues cleanup if one step throws", async () => {
    const deps = createMockDeps({
      io: {
        close: vi.fn(() => {
          throw new Error("io close failed");
        }),
      } as unknown as ShutdownDeps["io"],
    });

    const { shutdown } = createGracefulShutdown(deps);
    await shutdown();

    expect(deps.closePool).toHaveBeenCalledTimes(1);
    expect(deps.logger.error as ReturnType<typeof vi.fn>).toHaveBeenCalled();
  });

  it("resolves promise after all steps complete", async () => {
    const deps = createMockDeps();
    const { shutdown } = createGracefulShutdown(deps);

    await expect(shutdown()).resolves.toBeUndefined();
  });

  it("force timeout calls process.exit(1)", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const deps = createMockDeps({
      httpServer: {
        close: vi.fn(), // never calls callback, simulating a hang
      } as unknown as ShutdownDeps["httpServer"],
      forceTimeoutMs: 5_000,
    });

    const { shutdown } = createGracefulShutdown(deps);
    void shutdown();

    vi.advanceTimersByTime(5_000);

    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();

    // The promise will never resolve since httpServer.close never calls back,
    // but force exit was triggered.
  });
});

describe("registerProcessErrorHandlers", () => {
  it("registers uncaughtException listener", () => {
    const logger = { fatal: vi.fn(), info: vi.fn() } as unknown as ShutdownDeps["logger"];
    const shutdown = vi.fn().mockResolvedValue(undefined);

    const before = process.listenerCount("uncaughtException");
    registerProcessErrorHandlers(logger, shutdown);

    expect(process.listenerCount("uncaughtException")).toBe(before + 1);

    // Cleanup
    const listeners = process.listeners("uncaughtException");
    process.removeListener(
      "uncaughtException",
      listeners[listeners.length - 1] as (...args: unknown[]) => void,
    );
  });

  it("registers unhandledRejection listener", () => {
    const logger = { fatal: vi.fn(), info: vi.fn() } as unknown as ShutdownDeps["logger"];
    const shutdown = vi.fn().mockResolvedValue(undefined);

    const before = process.listenerCount("unhandledRejection");
    registerProcessErrorHandlers(logger, shutdown);

    expect(process.listenerCount("unhandledRejection")).toBe(before + 1);

    // Cleanup
    const listeners = process.listeners("unhandledRejection");
    process.removeListener(
      "unhandledRejection",
      listeners[listeners.length - 1] as (...args: unknown[]) => void,
    );
  });

  it("uncaughtException handler calls logger.fatal with correct event", async () => {
    const logger = { fatal: vi.fn(), info: vi.fn() } as unknown as ShutdownDeps["logger"];
    const shutdown = vi.fn().mockResolvedValue(undefined);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    registerProcessErrorHandlers(logger, shutdown);

    const listeners = process.listeners("uncaughtException");
    const handler = listeners[listeners.length - 1] as (err: Error) => void;
    const testError = new Error("test uncaught");
    handler(testError);

    // Give shutdown promise time to settle
    await vi.waitFor(() => {
      expect(logger.fatal).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "uncaught_exception",
          err: testError,
        }),
      );
    });

    process.removeListener("uncaughtException", handler as (...args: unknown[]) => void);
    exitSpy.mockRestore();
  });

  it("uncaughtException handler calls shutdown", async () => {
    const logger = { fatal: vi.fn(), info: vi.fn() } as unknown as ShutdownDeps["logger"];
    const shutdown = vi.fn().mockResolvedValue(undefined);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    registerProcessErrorHandlers(logger, shutdown);

    const listeners = process.listeners("uncaughtException");
    const handler = listeners[listeners.length - 1] as (err: Error) => void;
    handler(new Error("test"));

    await vi.waitFor(() => {
      expect(shutdown).toHaveBeenCalled();
    });

    process.removeListener("uncaughtException", handler as (...args: unknown[]) => void);
    exitSpy.mockRestore();
  });

  it("unhandledRejection handler calls logger.fatal", async () => {
    const logger = { fatal: vi.fn(), info: vi.fn() } as unknown as ShutdownDeps["logger"];
    const shutdown = vi.fn().mockResolvedValue(undefined);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    registerProcessErrorHandlers(logger, shutdown);

    const listeners = process.listeners("unhandledRejection");
    const handler = listeners[listeners.length - 1] as (reason: unknown) => void;
    handler("unhandled reason");

    await vi.waitFor(() => {
      expect(logger.fatal).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "unhandled_rejection",
          err: "unhandled reason",
        }),
      );
    });

    process.removeListener("unhandledRejection", handler as (...args: unknown[]) => void);
    exitSpy.mockRestore();
  });

  it("unhandledRejection handler calls shutdown", async () => {
    const logger = { fatal: vi.fn(), info: vi.fn() } as unknown as ShutdownDeps["logger"];
    const shutdown = vi.fn().mockResolvedValue(undefined);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    registerProcessErrorHandlers(logger, shutdown);

    const listeners = process.listeners("unhandledRejection");
    const handler = listeners[listeners.length - 1] as (reason: unknown) => void;
    handler("reason");

    await vi.waitFor(() => {
      expect(shutdown).toHaveBeenCalled();
    });

    process.removeListener("unhandledRejection", handler as (...args: unknown[]) => void);
    exitSpy.mockRestore();
  });
});
