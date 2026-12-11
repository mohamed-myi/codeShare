import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { testRoutes } from "../../routes/test.js";

const mockProblemRepository = vi.hoisted(() => ({
  softDeleteE2eImportedProblems: vi.fn(),
}));

const mockResetSocketIORateLimits = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  problemRepository: mockProblemRepository,
}));

vi.mock("../../ws/socketio.js", () => ({
  resetSocketIORateLimits: mockResetSocketIORateLimits,
}));

describe("POST /api/test/reset", () => {
  afterEach(async () => {
    await globalCounters.reset();
    mockProblemRepository.softDeleteE2eImportedProblems.mockReset();
    mockResetSocketIORateLimits.mockReset();
  });

  it("resets runtime state and cleans persisted E2E imports", async () => {
    mockProblemRepository.softDeleteE2eImportedProblems.mockResolvedValue({
      softDeletedProblemCount: 3,
    });
    const roomStore = new MemoryRoomStore();
    const room = await roomStore.create("collaboration");
    await roomStore.create("interview");
    await globalCounters.recordImport();

    const app = Fastify();
    await app.register(testRoutes, { roomStore });

    const response = await app.inject({
      method: "POST",
      url: "/api/test/reset",
    });

    expect(response.statusCode).toBe(200);
    expect(mockProblemRepository.softDeleteE2eImportedProblems).toHaveBeenCalledTimes(1);
    expect(mockResetSocketIORateLimits).toHaveBeenCalledTimes(1);
    await expect(roomStore.get(room.roomCode)).resolves.toBeUndefined();
    await expect(globalCounters.canImport(1)).resolves.toBe(true);
    expect(response.json()).toEqual({
      ok: true,
      roomCount: 0,
      e2eImportCleanup: {
        softDeletedProblemCount: 3,
      },
    });

    await app.close();
  });
});
