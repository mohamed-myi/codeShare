import type { UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { act, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// AC-L26b with R-8, R-11 and R-13: the others get the polite notice "<name> joined the room"
// once when a person takes a new seat, from any view. A reconnect, a reload, the person's own
// join and a room sync give no notice.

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
const SOLVER_PATH = `${ROOM_PATH}/solve`;
const BLAIR_JOINED = /^Blair joined the room\.?$/;

function renderRoom(initialEntry = ROOM_PATH) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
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

function alertRegions() {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role="alert"], [aria-live="assertive"]'),
  );
}

function allLiveText() {
  return Array.from(
    document.querySelectorAll('[aria-live="polite"], [role="status"], [role="alert"]'),
  )
    .map((region) => region.textContent ?? "")
    .join(" ");
}

/** Every element inside a polite live region whose text matches. */
function politeMatches(text: string | RegExp) {
  return politeRegions().flatMap((region) => within(region).queryAllByText(text));
}

/** Blair takes a new seat; the copy sent to the others carries no tokens. */
function partnerArrival(
  stateVersion: number,
  extra: Partial<UserJoinedPayload> & { isArrival?: unknown } = {},
): UserJoinedPayload {
  return {
    ...joinedAt(stateVersion, false),
    displayName: "Blair",
    ...extra,
  } as UserJoinedPayload;
}

/** Alice connects and gets her own join reply. */
function joinAsAlice() {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
  });
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  sessionStorage.clear();
  mocks.socket.reset();
  vi.useRealTimers();
});

describe("AC-L26b: partner joined notice", () => {
  it("announces a new arrival once in a polite live region, not as an alert", () => {
    renderRoom();
    joinAsAlice();

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_JOINED, partnerArrival(2, { isArrival: true }));
    });

    expect(politeMatches(BLAIR_JOINED)).toHaveLength(1);
    for (const region of alertRegions()) {
      expect(region.textContent ?? "").not.toMatch(/joined the room/);
    }
  });

  it("announces a new arrival on the Solver too", () => {
    renderRoom(SOLVER_PATH);
    joinAsAlice();

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_JOINED, partnerArrival(2, { isArrival: true }));
    });

    expect(politeMatches(BLAIR_JOINED)).toHaveLength(1);
  });

  it("shows no notice when the partner reloads or reconnects with their token", () => {
    renderRoom();
    joinAsAlice();

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_JOINED, partnerArrival(2, { isArrival: true }));
      mocks.socket.trigger(SocketEvents.USER_LEFT, { userId: "user-2", stateVersion: 3 });
      mocks.socket.trigger(SocketEvents.USER_JOINED, partnerArrival(4, { isArrival: false }));
    });

    // Only the first, real arrival is announced.
    expect(politeMatches(BLAIR_JOINED)).toHaveLength(1);
  });

  it("shows no notice for a broadcast without isArrival, as from an older instance", () => {
    renderRoom();
    joinAsAlice();
    const legacy = partnerArrival(2);
    delete (legacy as { isArrival?: unknown }).isArrival;

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_JOINED, legacy);
      mocks.socket.trigger(
        SocketEvents.USER_JOINED,
        partnerArrival(3, { userId: "user-3", displayName: "Casey", isArrival: true }),
      );
    });

    expect(politeMatches(/^Casey joined the room\.?$/)).toHaveLength(1);
    expect(allLiveText()).not.toContain("Blair");
  });

  it("shows no notice for this person's own join, or for a room sync", () => {
    renderRoom();

    act(() => {
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.USER_JOINED, {
        ...joinedAt(1, true),
        isArrival: true,
      });
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        syncAt(2, {
          users: [
            { id: "user-1", displayName: "Alice", role: "peer", connected: true },
            { id: "user-2", displayName: "Blair", role: "peer", connected: true },
          ],
        }),
      );
      mocks.socket.trigger(
        SocketEvents.USER_JOINED,
        partnerArrival(3, { userId: "user-3", displayName: "Casey", isArrival: true }),
      );
    });

    expect(politeMatches(/^Casey joined the room\.?$/)).toHaveLength(1);
    expect(allLiveText()).not.toMatch(/Alice joined the room|Blair joined the room/);
  });

  it("shows no notice for an arrival older than the current users list", () => {
    renderRoom();
    joinAsAlice();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        syncAt(5, {
          users: [
            { id: "user-1", displayName: "Alice", role: "peer", connected: true },
            { id: "user-2", displayName: "Blair", role: "peer", connected: true },
          ],
        }),
      );
      mocks.socket.trigger(SocketEvents.USER_JOINED, partnerArrival(4, { isArrival: true }));
      mocks.socket.trigger(
        SocketEvents.USER_JOINED,
        partnerArrival(6, { userId: "user-3", displayName: "Casey", isArrival: true }),
      );
    });

    expect(politeMatches(/^Casey joined the room\.?$/)).toHaveLength(1);
    expect(allLiveText()).not.toMatch(/Blair joined the room/);
  });

  it.each([
    ["an empty name", ""],
    ["a name of only spaces", "   "],
    ["a name over 30 characters", "y".repeat(31)],
  ])("shows no notice for an arrival with %s", (_label, displayName) => {
    renderRoom();
    joinAsAlice();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.USER_JOINED,
        partnerArrival(2, { displayName, isArrival: true }),
      );
      mocks.socket.trigger(
        SocketEvents.USER_JOINED,
        partnerArrival(3, { userId: "user-3", displayName: "Casey", isArrival: true }),
      );
    });

    expect(politeMatches(/joined the room/)).toHaveLength(1);
    expect(politeMatches(/^Casey joined the room\.?$/)).toHaveLength(1);
  });

  it("renders the name as text, never as HTML (R-11)", () => {
    renderRoom();
    joinAsAlice();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.USER_JOINED,
        partnerArrival(2, { displayName: "<b>Blair</b>", isArrival: true }),
      );
    });

    expect(politeMatches(/^<b>Blair<\/b> joined the room\.?$/)).toHaveLength(1);
    for (const region of politeRegions()) {
      expect(region.querySelector("b")).toBeNull();
    }
  });
});

describe("live interviewer announcements", () => {
  const message = {
    id: "m1",
    text: "How fast?",
    timestamp: "2026-12-01T10:00:00.000Z",
    role: "interviewer",
    authorName: "AI interviewer",
    problemId: "p1",
  };
  it("includes both messages if a user reply and a response arrive together", () => {
    renderRoom();
    joinAsAlice();
    act(() => {
      mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, {
        ...message,
        id: "partner",
        role: "user",
        authorName: "Bob",
        text: "Can you help?",
      });
      mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, message);
    });
    expect(politeMatches("Bob: Can you help?")).toHaveLength(1);
    expect(politeMatches("AI interviewer: How fast?")).toHaveLength(1);
  });

  it.each([
    ROOM_PATH,
    SOLVER_PATH,
  ])("announces each live message once and stays silent on replays at %s", (path) => {
    renderRoom(path);
    joinAsAlice();
    act(() => {
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(1, { interviewerEnabled: true }));
      mocks.socket.trigger(SocketEvents.INTERVIEWER_HISTORY, {
        stateVersion: 1,
        phase: "coding",
        transcript: [{ ...message, id: "old" }],
        lastScorecard: null,
      });
      mocks.socket.trigger(SocketEvents.INTERVIEWER_STATE, {
        enabled: true,
        phase: "coding",
        transcript: [{ ...message, id: "old" }],
        interventionsUsed: 1,
        interventionLimit: 4,
      });
    });
    expect(allLiveText()).not.toContain(message.text);
    act(() => mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, message));
    const [first] = politeMatches("AI interviewer: How fast?");
    expect(first).toBeInTheDocument();
    act(() => mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, message));
    expect(politeMatches("AI interviewer: How fast?")).toEqual([first]);
    act(() => mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, { ...message, id: "next" }));
    expect(politeMatches("AI interviewer: How fast?")[0]).not.toBe(first);
  });

  it.each([
    ["peer", "Alice", false],
    ["peer", "Bob", true],
    ["candidate", "Alice", false],
    ["interviewer", "Alice", true],
  ] as const)("filters the live user echo for %s hearing %s", (role, authorName, announces) => {
    renderRoom();
    joinAsAlice();
    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        syncAt(2, {
          mode: role === "peer" ? "collaboration" : "interview",
          interviewerEnabled: true,
          users: [{ id: "user-1", displayName: "Alice", role, connected: true }],
        }),
      );
      mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, {
        ...message,
        role: "user",
        authorName,
      });
    });
    expect(politeMatches(`${authorName}: How fast?`)).toHaveLength(announces ? 1 : 0);
  });
});
