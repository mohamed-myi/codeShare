import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../../__tests__/helpers/logCaptureHelper.js";
import { describeWithRedis } from "../../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../redis/clients.js";
import type { DeadlineKey } from "../deadline.js";
import {
  deadlineMetaKey,
  deadlinesKey,
  encodeDeadlineMember,
  roomDeadlinesKey,
} from "../deadlineMember.js";
import type { RedisDeadlineScheduler } from "../redisDeadlineScheduler.js";
import {
  dueIn,
  dueNow,
  OTHER_ROOM,
  ROOM,
  recordDeadlines,
  waitForValue,
} from "./deadlineTestHelpers.js";
import {
  connectTestClients,
  deleteKeys,
  pendingDeadlines,
  schedulerOnClients,
} from "./redisDeadlineTestHelpers.js";

describeWithRedis("RedisDeadlineScheduler companion keys", (redis) => {
  let keyPrefix: string;
  let logs: CapturedLogs;
  let clients: RedisClients;
  let scheduler: RedisDeadlineScheduler;

  beforeEach(async () => {
    keyPrefix = redis.uniqueKeyPrefix();
    logs = createCapturingLogger();
    clients = await connectTestClients(redis.url, logs.logger);
    scheduler = schedulerOnClients({ clients, keyPrefix, logger: logs.logger });
  });

  afterEach(async () => {
    await scheduler.stop();
    await deleteKeys(clients, keyPrefix);
    await clients.close();
  });

  const pending = () => pendingDeadlines(clients, keyPrefix);

  /** The meta fields and the room set entry kept beside a member. */
  async function companions(key: DeadlineKey) {
    const member = encodeDeadlineMember(key);
    const meta = deadlineMetaKey(keyPrefix);
    return {
      due: await clients.command.hGet(meta, `due:${member}`),
      tries: await clients.command.hGet(meta, `tries:${member}`),
      inRoomSet: await clients.command.sIsMember(roomDeadlinesKey(keyPrefix, key.roomCode), member),
    };
  }

  async function expectNoCompanions(roomCode: string): Promise<void> {
    expect(await clients.command.hLen(deadlineMetaKey(keyPrefix))).toBe(0);
    expect(await clients.command.exists(roomDeadlinesKey(keyPrefix, roomCode))).toBe(0);
  }

  it("keeps meta fields and a room set entry while a deadline is pending", async () => {
    await scheduler.schedule(dueIn(60_000, "user-1"));

    expect(await companions(dueNow("user-1"))).toEqual({
      due: expect.any(String),
      tries: null,
      inRoomSet: 1,
    });
  });

  it("removes them when a handler completes", async () => {
    const recorder = recordDeadlines();
    await scheduler.schedule(dueNow("user-1"));

    scheduler.start(recorder.handler);

    await recorder.waitForCalls("user-1");
    await waitForValue(pending, 0);
    await expectNoCompanions(ROOM);
  });

  it("removes them on cancel", async () => {
    await scheduler.schedule(dueIn(60_000, "user-1"));

    await scheduler.cancel({ kind: "grace_expiry", roomCode: ROOM, subject: "user-1" });

    expect(await pending()).toBe(0);
    await expectNoCompanions(ROOM);
  });

  it("removes them for every deadline of the room on cancelRoom, and only that room", async () => {
    await scheduler.schedule(dueIn(60_000, "user-1"));
    await scheduler.schedule({ ...dueIn(60_000, "request-1"), kind: "hint_consent_timeout" });
    await scheduler.schedule(dueIn(60_000, "user-2", OTHER_ROOM));

    await scheduler.cancelRoom(ROOM);

    expect(await pending()).toBe(1);
    expect(await companions(dueNow("user-1"))).toEqual({ due: null, tries: null, inRoomSet: 0 });
    expect(await clients.command.exists(roomDeadlinesKey(keyPrefix, ROOM))).toBe(0);
    expect(await companions(dueNow("user-2", OTHER_ROOM))).toMatchObject({ inRoomSet: 1 });
  });

  it("removes them when it drops a malformed member", async () => {
    const meta = deadlineMetaKey(keyPrefix);
    const badScore = encodeDeadlineMember(dueNow("user-1"));
    const badShape = '["grace_expiry","abc","user-1"]';
    await clients.command.zAdd(deadlinesKey(keyPrefix), [
      { score: -Infinity, value: badScore },
      { score: 0, value: badShape },
    ]);
    await clients.command.hSet(meta, {
      [`due:${badScore}`]: "not-a-number",
      [`tries:${badScore}`]: "1",
      [`due:${badShape}`]: "0",
    });
    await clients.command.sAdd(roomDeadlinesKey(keyPrefix, ROOM), badScore);
    const recorder = recordDeadlines();
    await scheduler.schedule(dueNow("sentinel", OTHER_ROOM));

    scheduler.start(recorder.handler);

    await recorder.waitForCalls("sentinel");
    await waitForValue(pending, 0);
    expect(recorder.callsFor("user-1")).toEqual([]);
    await expectNoCompanions(ROOM);
  });
});
