import { problemRepository } from "@codeshare/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { globalCounters } from "../lib/rateLimitCounters.js";
import { destroyAllRooms } from "../lib/roomRuntime.js";
import type { ManagedRoomStore } from "../models/RoomStore.js";
import { resetSocketIORateLimits } from "../ws/socketio.js";

const TEST_SECRET = process.env.TEST_ROUTE_SECRET ?? "";

export interface TestRouteOptions {
  roomStore: Pick<ManagedRoomStore, "listCodes" | "destroy" | "count">;
}

function requireTestSecret(request: FastifyRequest, reply: FastifyReply, done: () => void): void {
  if (TEST_SECRET && request.headers["x-test-secret"] !== TEST_SECRET) {
    reply.status(403).send({ error: "Forbidden" });
    return;
  }
  done();
}

export async function testRoutes(app: FastifyInstance, options: TestRouteOptions): Promise<void> {
  app.addHook("preHandler", requireTestSecret);

  app.post("/api/test/reset", async () => {
    await destroyAllRooms(options.roomStore);
    await globalCounters.reset();
    await resetSocketIORateLimits();
    const e2eImportCleanup = await problemRepository.softDeleteE2eImportedProblems();

    return {
      ok: true,
      roomCount: await options.roomStore.count(),
      e2eImportCleanup,
    };
  });

  app.post("/api/test/gc", async () => {
    if (typeof globalThis.gc === "function") {
      globalThis.gc();
      return { ok: true, gcTriggered: true };
    }
    return { ok: false, gcTriggered: false, reason: "gc not exposed (start with --expose-gc)" };
  });
}
