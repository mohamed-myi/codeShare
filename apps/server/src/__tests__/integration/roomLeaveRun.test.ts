import type { RoomState } from "@codeshare/shared";
import { roomLeaveAckSchema, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { waitForEvent } from "../helpers/socketTestHelper.js";
import {
  createHeldJudge0,
  createStoreFixture,
  makeBoilerplate,
  makeProblem,
  makeVisibleCase,
  OLD_PROBLEM_ID,
  type StoreFixture,
} from "../helpers/storeHandlerFixture.js";

// AC-H2l, R-14: a run the leaver started keeps going after Leave room. Its result reaches the
// person who stays, and the room state names the leaver as the starter until the run ends,
// while the leaver is no longer in the room's users.

const mockGetById = vi.hoisted(() => vi.fn());
const mockFindBoilerplate = vi.hoisted(() => vi.fn());
const mockFindProblem = vi.hoisted(() => vi.fn());
const mockFindVisible = vi.hoisted(() => vi.fn());

vi.mock("../../services/ProblemService.js", () => ({ problemService: { getById: mockGetById } }));

vi.mock("@codeshare/db", () => ({
  testCaseRepository: { findVisible: mockFindVisible, findByProblemId: mockFindVisible },
  boilerplateRepository: { findByProblemAndLanguage: mockFindBoilerplate },
  problemRepository: { findById: mockFindProblem, findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

const STORES: Array<[string, () => RoomStore]> = [
  ["memory store", () => new MemoryRoomStore()],
  ["purity-wrapped memory store", () => wrapStoreForPurity(new MemoryRoomStore())],
];

const ACK_TIMEOUT_MS = 2_000;

describe.each(STORES)("a run the leaver started keeps going: %s", (_name, makeStore) => {
  let fixture: StoreFixture | undefined;

  beforeEach(async () => {
    await globalCounters.reset();
    for (const mock of [mockGetById, mockFindBoilerplate, mockFindProblem, mockFindVisible]) {
      mock.mockReset();
    }
    mockGetById.mockResolvedValue(null);
    mockFindBoilerplate.mockImplementation(async (id: string) => makeBoilerplate(id));
    mockFindProblem.mockImplementation(async (id: string) => makeProblem(id));
    mockFindVisible.mockImplementation(async (id: string) => [makeVisibleCase(id)]);
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  async function setup() {
    const judge0 = createHeldJudge0();
    const f = await createStoreFixture({ store: makeStore(), deps: { judge0Client: judge0 } });
    fixture = f;
    const alex = await f.join("Alex");
    const blair = await f.join("Blair");
    await f.setRoom((room) => {
      room.problemId = OLD_PROBLEM_ID;
    });
    return { f, judge0, alex, blair };
  }

  function leave(client: ClientSocket): Promise<unknown> {
    return client.timeout(ACK_TIMEOUT_MS).emitWithAck(SocketEvents.ROOM_LEAVE);
  }

  it.each([
    ["Run", SocketEvents.CODE_RUN, "run"],
    ["Submit", SocketEvents.CODE_SUBMIT, "submit"],
  ] as const)("finishes a %s the leaver started and sends the result to the stayer", async (_label, event, executionType) => {
    const { f, judge0, alex, blair } = await setup();
    const started = waitForEvent(alex, SocketEvents.EXECUTION_STARTED);
    blair.emit(event);
    await started;

    expect(roomLeaveAckSchema.parse(await leave(blair))).toEqual({ ok: true });

    const during = await f.room();
    expect(during.users.map((user) => user.displayName)).toEqual(["Alex"]);
    expect(during.executionStartedBy).toEqual({ displayName: "Blair", executionType });

    const result = waitForEvent(alex, SocketEvents.EXECUTION_RESULT);
    judge0.releaseAll();
    await expect(result).resolves.toBeDefined();
    await vi.waitFor(async () => expect((await f.room()).executionStartedBy).toBeNull());
  });

  it("shows a person who takes the freed seat the leaver as the starter, and sends them the result", async () => {
    const { f, judge0, alex, blair } = await setup();
    const started = waitForEvent(alex, SocketEvents.EXECUTION_STARTED);
    blair.emit(SocketEvents.CODE_RUN);
    await started;
    await leave(blair);

    const reloaded = await f.connect();
    const sync = waitForEvent<RoomState>(reloaded, SocketEvents.ROOM_SYNC);
    const joined = waitForEvent(reloaded, SocketEvents.USER_JOINED);
    reloaded.emit(SocketEvents.USER_JOIN, { displayName: "Casey" });
    const [state] = await Promise.all([sync, joined]);

    expect(state.users.map((user) => user.displayName)).toEqual(["Alex", "Casey"]);
    expect(state.executionStartedBy).toEqual({ displayName: "Blair", executionType: "run" });
    const result = waitForEvent(reloaded, SocketEvents.EXECUTION_RESULT);
    judge0.releaseAll();
    await expect(result).resolves.toBeDefined();
  });
});
