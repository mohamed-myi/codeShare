import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InterviewerStateInvalidError } from "../interviewerState.js";
import type { InterviewerStore } from "../interviewerStore.js";
import { storedState } from "./interviewerFixtures.js";

export interface InterviewerStoreContractOptions {
  makeStore: () => Promise<InterviewerStore>;
  /** Runs the lease TTL out, by clock or by expiring the key, so an unrenewed lease is gone. */
  passLeaseTtl: () => Promise<void>;
  /** Writes stored text as another release or a fault would. */
  writeRawState: (roomCode: string, raw: string) => Promise<void>;
  cleanup?: () => Promise<void>;
}

const ROOM = "abc-xyz";
const HOLDER = "token-holder";
const OTHER = "token-other";

/** Registers the InterviewerStore contract tests for one store setup. */
export function registerInterviewerStoreContract(
  name: string,
  options: InterviewerStoreContractOptions,
): void {
  describe(`InterviewerStore contract: ${name}`, () => {
    let store: InterviewerStore;

    beforeEach(async () => {
      store = await options.makeStore();
    });

    afterEach(async () => {
      await store.destroy(ROOM);
      await options.cleanup?.();
    });

    registerLeaseTests(() => store, options);
    registerStateTests(() => store, options);
  });
}

function registerLeaseTests(
  getStore: () => InterviewerStore,
  options: InterviewerStoreContractOptions,
): void {
  it("gives the lease to 1 of 2 takers at a time", async () => {
    const store = getStore();
    const results = await Promise.all([
      store.acquireLease(ROOM, HOLDER),
      store.acquireLease(ROOM, OTHER),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("renews and confirms the lease only for its holder", async () => {
    const store = getStore();
    await store.acquireLease(ROOM, HOLDER);

    expect(await store.renewLease(ROOM, HOLDER)).toBe(true);
    expect(await store.renewLease(ROOM, OTHER)).toBe(false);
    expect(await store.holdsLease(ROOM, HOLDER)).toBe(true);
    expect(await store.holdsLease(ROOM, OTHER)).toBe(false);
  });

  it("releases only for the holder's token", async () => {
    const store = getStore();
    await store.acquireLease(ROOM, HOLDER);

    await store.releaseLease(ROOM, OTHER);
    expect(await store.holdsLease(ROOM, HOLDER)).toBe(true);

    await store.releaseLease(ROOM, HOLDER);
    expect(await store.acquireLease(ROOM, OTHER)).toBe(true);
  });

  it("frees an unrenewed lease after its TTL", async () => {
    const store = getStore();
    await store.acquireLease(ROOM, HOLDER);

    await options.passLeaseTtl();

    expect(await store.renewLease(ROOM, HOLDER)).toBe(false);
    expect(await store.acquireLease(ROOM, OTHER)).toBe(true);
  });
}

function registerStateTests(
  getStore: () => InterviewerStore,
  options: InterviewerStoreContractOptions,
): void {
  it("loads nothing for a room without state", async () => {
    expect(await getStore().load(ROOM)).toBeNull();
  });

  it("saves state for the lease holder and loads it back", async () => {
    const store = getStore();
    await store.acquireLease(ROOM, HOLDER);

    expect(await store.save(ROOM, HOLDER, storedState())).toBe(true);
    expect(await store.load(ROOM)).toEqual(storedState());
  });

  it("rejects a save by a runner that doesn't hold the lease", async () => {
    const store = getStore();
    await store.acquireLease(ROOM, HOLDER);
    await store.save(ROOM, HOLDER, storedState());

    expect(await store.save(ROOM, OTHER, storedState({ phase: "wrapped" }))).toBe(false);
    expect((await store.load(ROOM))?.phase).toBe("coding");
  });

  it("rejects a save after the lease expired and another runner took it", async () => {
    const store = getStore();
    await store.acquireLease(ROOM, HOLDER);
    await options.passLeaseTtl();
    await store.acquireLease(ROOM, OTHER);
    await store.save(ROOM, OTHER, storedState({ phase: "awaiting_approach" }));

    expect(await store.save(ROOM, HOLDER, storedState({ phase: "wrapped" }))).toBe(false);
    expect((await store.load(ROOM))?.phase).toBe("awaiting_approach");
  });

  it("ends the state and the lease only for the holder", async () => {
    const store = getStore();
    await store.acquireLease(ROOM, HOLDER);
    await store.save(ROOM, HOLDER, storedState());

    expect(await store.end(ROOM, OTHER)).toBe(false);
    expect(await store.load(ROOM)).not.toBeNull();

    expect(await store.end(ROOM, HOLDER)).toBe(true);
    expect(await store.load(ROOM)).toBeNull();
    expect(await store.acquireLease(ROOM, OTHER)).toBe(true);
  });

  it("destroys the state and the lease for any caller", async () => {
    const store = getStore();
    await store.acquireLease(ROOM, HOLDER);
    await store.save(ROOM, HOLDER, storedState());

    await store.destroy(ROOM);

    expect(await store.load(ROOM)).toBeNull();
    expect(await store.holdsLease(ROOM, HOLDER)).toBe(false);
  });

  it("rejects stored text that fails validation", async () => {
    await options.writeRawState(ROOM, JSON.stringify({ phase: "coding" }));

    await expect(getStore().load(ROOM)).rejects.toBeInstanceOf(InterviewerStateInvalidError);
  });
}
