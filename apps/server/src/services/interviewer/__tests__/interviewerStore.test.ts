import { MemoryInterviewerStore } from "../interviewerStore.js";
import { registerInterviewerStoreContract } from "./interviewerStoreContract.js";

const LEASE_TTL_MS = 1_000;
let nowMs = 0;
let states = new Map<string, string>();

registerInterviewerStoreContract("memory", {
  makeStore: async () => {
    nowMs = 0;
    states = new Map();
    return new MemoryInterviewerStore({ leaseTtlMs: LEASE_TTL_MS, now: () => nowMs, states });
  },
  passLeaseTtl: async () => {
    nowMs += LEASE_TTL_MS + 1;
  },
  writeRawState: async (roomCode, raw) => {
    states.set(roomCode, raw);
  },
});
