import { SocketEvents } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { describe, expect, it, vi } from "vitest";
import { bindSocketHandlers, createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// AC-M16d and AC-L50b with R-11 and R-13: the end and a new target give a notice only from the
// event that says it happened now. Room state with the same change gives none.

vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));

function setup() {
  let state: ClientRoomState = initialRoomState;
  const notify = vi.fn();
  const handlers = createRoomSocketHandlers({
    dispatch: (action) => {
      state = roomReducer(state, action);
    },
    notify,
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    roomCode: "abc-xyz",
    socket: { id: "socket-1", io: { reconnection: vi.fn() } } as unknown as Socket,
    logSessionPersistFailure: vi.fn(),
  });
  handlers.onUserJoined(joinedAt(1, true));
  return { handlers, notify, state: () => state };
}

const INTERVIEW = {
  mode: "interview",
  interviewStartedAt: "2026-12-12T10:00:00.000Z",
  interviewElapsedMs: 60_000,
} as const;

describe("AC-M16d: interview:ended", () => {
  it("shows 'Alex ended the interview' once", () => {
    const { handlers, notify } = setup();

    handlers.onInterviewEnded({ endedBy: "Alex", stateVersion: 3 });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Alex ended the interview" });
  });

  it("shows the notice even after the room state with the end arrived first", () => {
    const { handlers, notify } = setup();
    handlers.onRoomSync(syncAt(3, { ...INTERVIEW, interviewEndedAt: "2026-12-12T10:05:00.000Z" }));

    handlers.onInterviewEnded({ endedBy: "Alex", stateVersion: 3 });

    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Alex ended the interview" });
  });

  it("shows no notice for a room state that carries the end, as on a join or reload", () => {
    const { handlers, notify } = setup();

    handlers.onRoomSync(syncAt(3, { ...INTERVIEW, interviewEndedAt: "2026-12-12T10:05:00.000Z" }));

    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty name", { endedBy: "", stateVersion: 3 }],
    ["no name", { stateVersion: 3 }],
  ])("shows no notice for %s", (_label, payload) => {
    const { handlers, notify } = setup();

    handlers.onInterviewEnded(payload);

    expect(notify).not.toHaveBeenCalled();
  });
});

describe("AC-L50b: interview:target:changed", () => {
  it("shows 'Alex set the target to 8 min'", () => {
    const { handlers, notify } = setup();

    handlers.onInterviewTargetChanged({ minutes: 8, setBy: "Alex", stateVersion: 3 });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Alex set the target to 8 min" });
  });

  it("shows no notice for a room state with a new target", () => {
    const { handlers, notify } = setup();

    handlers.onRoomSync(syncAt(3, { ...INTERVIEW, interviewTargetMinutes: 8 }));

    expect(notify).not.toHaveBeenCalled();
  });

  it("shows no notice for an event older than the room state already applied", () => {
    const { handlers, notify } = setup();
    handlers.onRoomSync(syncAt(5, { ...INTERVIEW, interviewTargetMinutes: 12 }));

    handlers.onInterviewTargetChanged({ minutes: 8, setBy: "Alex", stateVersion: 3 });

    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ["an invalid name", { minutes: 8, setBy: "", stateVersion: 3 }],
    ["minutes out of range", { minutes: 2, setBy: "Alex", stateVersion: 3 }],
  ])("shows no notice for %s", (_label, payload) => {
    const { handlers, notify } = setup();

    handlers.onInterviewTargetChanged(payload);

    expect(notify).not.toHaveBeenCalled();
  });
});

describe("binding the new events", () => {
  it("listens for both events and stops on cleanup", () => {
    const { handlers } = setup();
    const on = vi.fn();
    const off = vi.fn();
    const unbind = bindSocketHandlers({ on, off } as unknown as Socket, handlers);

    const bound = on.mock.calls.map(([event]) => event);
    expect(bound).toEqual(
      expect.arrayContaining([SocketEvents.INTERVIEW_ENDED, SocketEvents.INTERVIEW_TARGET_CHANGED]),
    );
    unbind();
    const unbound = off.mock.calls.map(([event]) => event);
    expect(unbound).toEqual(
      expect.arrayContaining([SocketEvents.INTERVIEW_ENDED, SocketEvents.INTERVIEW_TARGET_CHANGED]),
    );
  });
});

describe("AC-XF1b: the next AI session starting after a switch", () => {
  const nextSessionSync = (version: number) =>
    syncAt(version, {
      ...INTERVIEW,
      interviewerEnabled: true,
      isInterviewerSessionEnded: false,
      isScorecardPending: false,
    });
  // A runner's state is unversioned.
  const wrappedState = {
    enabled: true,
    phase: "wrapped",
    interventionsUsed: 0,
    interventionLimit: 5,
    transcript: [],
  };

  it("keeps the sync's open session when the sync comes before the wrapped phase", () => {
    const { handlers, state } = setup();
    handlers.onRoomSync(nextSessionSync(3));
    handlers.onInterviewerState(wrappedState);

    expect(state().interviewerPhase).toBe("wrapped");
    expect(state().isAiSessionOpenInSync).toBe(true);
  });

  it("keeps the sync's open session when the sync comes after the wrapped phase", () => {
    const { handlers, state } = setup();
    handlers.onInterviewerState(wrappedState);
    handlers.onRoomSync(nextSessionSync(3));

    expect(state().interviewerPhase).toBe("wrapped");
    expect(state().isAiSessionOpenInSync).toBe(true);
  });

  it.each([
    ["the session ended", { isInterviewerSessionEnded: true }],
    ["a scorecard pending", { isScorecardPending: true }],
    ["the AI off", { interviewerEnabled: false }],
    ["an older server without the flag", { isInterviewerSessionEnded: undefined }],
  ])("is false with %s", (_label, overrides) => {
    const { handlers, state } = setup();
    handlers.onRoomSync({ ...nextSessionSync(3), ...overrides });

    expect(state().isAiSessionOpenInSync).toBe(false);
  });

  // An ordinary switch sends only problem:loaded, never a room state.
  const switchTo = (version: number, problemId: string) => ({
    ...problemLoadedAt(version, problemId),
    pickedBy: "Bob",
    isSwitch: true,
    isEditorReset: true,
  });
  const scoredSync = (version: number, overrides: Record<string, unknown> = {}) =>
    syncAt(version, {
      ...INTERVIEW,
      interviewerEnabled: true,
      isInterviewerSessionEnded: true,
      isScorecardPending: false,
      ...overrides,
    });

  it("is true after a switch with problem:loaded only, while the phase is still wrapped", () => {
    const { handlers, state } = setup();
    handlers.onRoomSync(scoredSync(3));
    handlers.onInterviewerState(wrappedState);
    expect(state().isAiSessionOpenInSync).toBe(false);

    handlers.onProblemLoaded(switchTo(4, "p2"));

    expect(state().problemId).toBe("p2");
    expect(state().interviewerPhase).toBe("wrapped");
    expect(state().isAiSessionOpenInSync).toBe(true);
  });

  it.each([
    ["the interview ended", { interviewEndedAt: "2026-12-12T10:05:00.000Z" }],
    ["the AI off", { interviewerEnabled: false }],
    ["a scorecard pending", { isInterviewerSessionEnded: false, isScorecardPending: true }],
  ])("stays false after a switch with %s", (_label, overrides) => {
    const { handlers, state } = setup();
    handlers.onRoomSync(scoredSync(3, overrides));

    handlers.onProblemLoaded(switchTo(4, "p2"));

    expect(state().problemId).toBe("p2");
    expect(state().isAiSessionOpenInSync).toBe(false);
  });

  it("keeps a newer room state's flag over an older switch", () => {
    const { handlers, state } = setup();
    handlers.onRoomSync(scoredSync(5, { problemId: "p2" }));

    handlers.onProblemLoaded(switchTo(4, "p2"));

    expect(state().isAiSessionOpenInSync).toBe(false);
  });
});
