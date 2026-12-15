import { SocketEvents } from "@codeshare/shared";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt } from "./utils/roomOrderFixtures.ts";

// AC-F37 with R-13: the hint request notice fires once per request. The HINT_PENDING the
// server sends again after it rejects a hint request restates a request that is still
// pending, so it never notifies again, and never notifies the requester about their own request.

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  passThrough: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({
    socket: mocks.socket,
    connected: mocks.socket.connected,
    connectionError: null,
  }),
}));
vi.mock("../providers/SocketProvider.tsx", () => ({ SocketProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({
  YjsProvider: mocks.passThrough,
  useYjsContext: () => ({ doc: null, provider: null }),
}));
vi.mock("../hooks/useProblems.ts", () => ({
  useProblems: () => ({ problems: [], loading: false, error: null }),
}));
vi.mock("../lib/logger.ts", () => ({ getBrowserLogger: () => mocks.logger }));
vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));

import { ProblemsPage } from "../pages/ProblemsPage.tsx";
import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";

mocks.socket = createMockSocket();

const ROOM_PATH = "/room/abc-xyz/session";

function renderRoom() {
  return render(
    <MemoryRouter initialEntries={[ROOM_PATH]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route index element={<ProblemsPage />} />
          <Route path="solve" element={<div data-testid="solver-view" />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function politeRegions() {
  return Array.from(document.querySelectorAll<HTMLElement>('[aria-live="polite"]'));
}

/** Counts the hint request notices for a name across the polite live regions. */
function hintNoticeCount(name: string) {
  const pattern = new RegExp(`${name}.*hint|hint.*${name}`, "i");
  return politeRegions().reduce(
    (count, region) => count + within(region).queryAllByText(pattern).length,
    0,
  );
}

/** Alice (user-1) joins, Bob (user-2) is already in the room. */
function joinRoom() {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
  });
}

const BOB_REQUEST = {
  requestId: "req-1",
  requestedBy: "user-2",
  displayName: "Bob",
  hintsUsed: 0,
  hintLimit: 2,
};

const ALICE_REQUEST = {
  requestId: "req-a",
  requestedBy: "user-1",
  displayName: "Alice",
  hintsUsed: 0,
  hintLimit: 2,
};

/** What the server sends a requester whose hint request it rejected while one is pending. */
function rejectWithPending(pending: typeof BOB_REQUEST, stateVersion: number) {
  act(() => {
    mocks.socket.trigger(SocketEvents.HINT_ERROR, {
      message: "A hint request is already pending.",
      stateVersion,
    });
    mocks.socket.trigger(SocketEvents.HINT_PENDING, { ...pending, stateVersion });
  });
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

describe("AC-F37 / R-13: hint request notice fires once per request", () => {
  it("keeps Review beyond 6 seconds, opens Solver from Problems, and clears it on resolution", () => {
    vi.useFakeTimers();
    try {
      renderRoom();
      joinRoom();
      act(() => {
        mocks.socket.trigger(SocketEvents.HINT_PENDING, {
          ...BOB_REQUEST,
          expiresInMs: 30000,
          stateVersion: 3,
        });
      });
      act(() => {
        vi.advanceTimersByTime(6100);
      });
      fireEvent.click(screen.getByRole("button", { name: "Review" }));
      expect(screen.getByTestId("solver-view")).toBeInTheDocument();
      act(() => {
        mocks.socket.trigger(SocketEvents.HINT_DENIED, { stateVersion: 4 });
      });
      expect(hintNoticeCount("Bob")).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't announce the partner's request again when the server re-sends it after a rejection", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_PENDING, { ...BOB_REQUEST, stateVersion: 3 });
    });
    expect(hintNoticeCount("Bob")).toBe(1);

    rejectWithPending(BOB_REQUEST, 4);

    expect(hintNoticeCount("Bob")).toBe(1);
  });

  it("announces the same request once however many times it is re-sent, and still announces a new one", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_PENDING, { ...BOB_REQUEST, stateVersion: 3 });
    });
    rejectWithPending(BOB_REQUEST, 4);
    rejectWithPending(BOB_REQUEST, 5);
    const first = screen.getByText("Bob requested a hint");
    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_DENIED, { stateVersion: 6 });
    });
    expect(first).not.toBeInTheDocument();
    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_PENDING, {
        ...BOB_REQUEST,
        requestId: "req-2",
        hintsUsed: 0,
        stateVersion: 7,
      });
    });

    expect(hintNoticeCount("Bob")).toBe(1);
    expect(screen.getByText("Bob requested a hint")).not.toBe(first);
  });

  it("doesn't announce this user's own pending request re-sent after their request was rejected", () => {
    renderRoom();
    joinRoom();

    rejectWithPending(ALICE_REQUEST, 3);

    expect(hintNoticeCount("Alice")).toBe(0);
    for (const region of politeRegions()) {
      expect(region.textContent ?? "").not.toMatch(/requested a hint/i);
    }
  });
});

describe("Hint refusal notices", () => {
  it.each([
    [1, "expired", "Your partner didn't answer in 1 second. You can ask again."],
    [1.5, "expired", "Your partner didn't answer in 30 seconds. You can ask again."],
    [undefined, "expired", "Your partner didn't answer in 30 seconds. You can ask again."],
    [5, "declined", "Your partner declined the hint."],
    [5, "unexpected", "Your partner declined the hint."],
    [5, undefined, "Your partner declined the hint."],
  ] as const)("announces %s seconds and %s only in the polite region", (seconds, reason, expected) => {
    vi.useFakeTimers();
    try {
      renderRoom();
      act(() => {
        mocks.socket.trigger(SocketEvents.USER_JOINED, {
          ...joinedAt(1, true),
          hintConsentSeconds: seconds,
        });
        mocks.socket.trigger(SocketEvents.USER_JOINED, {
          ...joinedAt(2, false),
          hintConsentSeconds: 77,
        });
        mocks.socket.trigger(SocketEvents.HINT_DENIED, { reason, stateVersion: 3 });
      });
      expect(screen.getByText(expected).closest('[aria-live="polite"]')).not.toBeNull();
      expect(screen.queryByRole("alert")?.textContent ?? "").toBe("");
      act(() => vi.advanceTimersByTime(5999));
      expect(screen.getByText(expected)).toBeDefined();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.queryByText(expected)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
