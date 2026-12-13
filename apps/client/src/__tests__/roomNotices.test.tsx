import type { ProblemLoadedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, PENDING_HINT, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// AC-F2, AC-F77, AC-F37 with R-3, R-11 and R-13: notices for picks and switches, a partner
// who left, and hint requests, shown from any view; a real pick moves everyone to the Solver.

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

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderRoom(initialEntry = ROOM_PATH) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route index element={<ProblemsPage />} />
          <Route path="solve" element={<div data-testid="solver-view" />} />
        </Route>
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

function pathname() {
  return screen.getByTestId("location").textContent;
}

function politeRegions() {
  return Array.from(document.querySelectorAll<HTMLElement>('[aria-live="polite"]'));
}

function politeText() {
  return politeRegions()
    .map((region) => region.textContent ?? "")
    .join(" ");
}

function allLiveText() {
  return Array.from(
    document.querySelectorAll('[aria-live="polite"], [role="status"], [role="alert"]'),
  )
    .map((region) => region.textContent ?? "")
    .join(" ");
}

/** Finds a notice by its text inside a polite live region, so it's announced. */
function politeNotice(text: string | RegExp) {
  for (const region of politeRegions()) {
    const found = within(region).queryByText(text);
    if (found) return found;
  }
  throw new Error(`No polite notice matched ${String(text)}. Polite text: "${politeText()}"`);
}

function hasPoliteNotice(text: string | RegExp) {
  return politeRegions().some((region) => within(region).queryByText(text) !== null);
}

function loadedProblem(
  stateVersion: number,
  problemId: string,
  title: string,
  pick: Partial<Pick<ProblemLoadedPayload, "pickedBy" | "isSwitch" | "isEditorReset">> = {},
): ProblemLoadedPayload {
  const base = problemLoadedAt(stateVersion, problemId);
  return { ...base, problem: { ...base.problem, title }, ...pick };
}

/** Alice joins, Bob is already in the room. */
function joinRoom() {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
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

describe("AC-F2: pick and switch notices", () => {
  it("announces a first pick and moves this person from Problems to the Solver", async () => {
    renderRoom();
    joinRoom();
    expect(pathname()).toBe(ROOM_PATH);

    act(() => {
      mocks.socket.trigger(
        SocketEvents.PROBLEM_LOADED,
        loadedProblem(3, "p1", "Two Sum", {
          pickedBy: "Alex",
          isSwitch: false,
          isEditorReset: true,
        }),
      );
    });

    expect(politeNotice(/^Alex picked Two Sum\.?$/)).toBeInTheDocument();
    await waitFor(() => expect(pathname()).toBe(SOLVER_PATH));
  });

  it("announces a switch that reset the editor with both sentences", async () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.PROBLEM_LOADED,
        loadedProblem(3, "p2", "Contains Duplicate", {
          pickedBy: "Alex",
          isSwitch: true,
          isEditorReset: true,
        }),
      );
    });

    expect(
      politeNotice("Alex switched to Contains Duplicate. The editor was reset."),
    ).toBeInTheDocument();
    await waitFor(() => expect(pathname()).toBe(SOLVER_PATH));
  });

  it("leaves out the second sentence when the editor reset failed", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.PROBLEM_LOADED,
        loadedProblem(3, "p2", "Contains Duplicate", {
          pickedBy: "Alex",
          isSwitch: true,
          isEditorReset: false,
        }),
      );
    });

    expect(politeNotice("Alex switched to Contains Duplicate.")).toBeInTheDocument();
    expect(politeText()).not.toContain("The editor was reset");
  });

  it("still shows the notice for a person already in the Solver, who stays there", () => {
    renderRoom(SOLVER_PATH);
    joinRoom();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.PROBLEM_LOADED,
        loadedProblem(3, "p2", "Contains Duplicate", {
          pickedBy: "Alex",
          isSwitch: true,
          isEditorReset: true,
        }),
      );
    });

    expect(
      politeNotice("Alex switched to Contains Duplicate. The editor was reset."),
    ).toBeInTheDocument();
    expect(pathname()).toBe(SOLVER_PATH);
  });

  it("shows no notice and moves nobody for the current problem sent on a join, reload or reconnect", async () => {
    renderRoom();

    act(() => {
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(2, { problemId: "p1" }));
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, loadedProblem(2, "p1", "Two Sum"));
    });
    act(() => {
      mocks.socket.trigger("disconnect");
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { problemId: "p1" }));
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, loadedProblem(3, "p1", "Two Sum"));
    });

    // Give a navigation effect the chance to run before checking it didn't.
    await act(async () => {
      await Promise.resolve();
    });
    expect(pathname()).toBe(ROOM_PATH);
    expect(allLiveText()).not.toContain("Two Sum");
    expect(allLiveText()).not.toMatch(/picked|switched/);
  });

  it("renders the picker's name as text, never as HTML (R-11)", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.PROBLEM_LOADED,
        loadedProblem(3, "p1", "Two Sum", {
          pickedBy: "<b>Al</b>",
          isSwitch: false,
          isEditorReset: true,
        }),
      );
    });

    expect(politeNotice(/^<b>Al<\/b> picked Two Sum\.?$/)).toBeInTheDocument();
    for (const region of politeRegions()) {
      expect(region.querySelector("b")).toBeNull();
    }
  });

  it("shows no pick notice for a picker name that breaks the display name rules", () => {
    renderRoom();
    joinRoom();
    const tooLong = "x".repeat(31);

    act(() => {
      mocks.socket.trigger(
        SocketEvents.PROBLEM_LOADED,
        loadedProblem(3, "p1", "Two Sum", {
          pickedBy: tooLong,
          isSwitch: false,
          isEditorReset: true,
        }),
      );
    });

    expect(allLiveText()).not.toContain(tooLong);
  });
});

describe("AC-F77: partner departed notice", () => {
  it("announces a person who left the room", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_DEPARTED, {
        userId: "user-2",
        displayName: "Blair",
        stateVersion: 3,
      });
    });

    expect(politeNotice(/^Blair left the room\.?$/)).toBeInTheDocument();
  });

  it("announces a departure from the Solver too", () => {
    renderRoom(SOLVER_PATH);
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_DEPARTED, { userId: "user-2", displayName: "Blair" });
    });

    expect(politeNotice(/^Blair left the room\.?$/)).toBeInTheDocument();
  });

  it("shows no notice for a short disconnect or a reload", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_LEFT, { userId: "user-2", stateVersion: 3 });
      mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(4, false));
    });

    expect(allLiveText()).not.toMatch(/left the room/);
    expect(allLiveText()).not.toContain("Bob");
  });

  it.each([
    ["a missing display name", { userId: "user-2" }],
    ["an empty display name", { userId: "user-2", displayName: "" }],
    ["a display name over 30 characters", { userId: "user-2", displayName: "y".repeat(31) }],
  ])("shows no notice for a departure with %s", (_label, payload) => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_DEPARTED, payload);
    });

    expect(allLiveText()).not.toMatch(/left the room/);
  });

  it("renders the departed name as text, never as HTML (R-11)", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.USER_DEPARTED, {
        userId: "user-2",
        displayName: "<i>Blair</i>",
      });
    });

    expect(politeNotice(/^<i>Blair<\/i> left the room\.?$/)).toBeInTheDocument();
    for (const region of politeRegions()) {
      expect(region.querySelector("i")).toBeNull();
    }
  });
});

describe("AC-F37: hint request notice", () => {
  const BOB_HINT_REQUEST = {
    requestId: "req-1",
    requestedBy: "user-2",
    displayName: "Bob",
    hintsUsed: 0,
    hintLimit: 2,
    stateVersion: 3,
  };

  it("announces the partner's hint request on the Problems page", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_PENDING, BOB_HINT_REQUEST);
    });

    expect(politeNotice(/Bob.*hint|hint.*Bob/i)).toBeInTheDocument();
  });

  it("announces the partner's hint request in the Solver", () => {
    renderRoom(SOLVER_PATH);
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_PENDING, BOB_HINT_REQUEST);
    });

    expect(politeNotice(/Bob.*hint|hint.*Bob/i)).toBeInTheDocument();
  });

  it("renders the requester's name as text, never as HTML (R-11)", () => {
    renderRoom();
    joinRoom();

    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_PENDING, {
        ...BOB_HINT_REQUEST,
        displayName: "<u>Bob</u>",
      });
    });

    expect(hasPoliteNotice(/<u>Bob<\/u>/)).toBe(true);
    for (const region of politeRegions()) {
      expect(region.querySelector("u")).toBeNull();
    }
  });

  it("shows no notice for a pending hint request sent in room state on a join (R-13)", () => {
    renderRoom();

    act(() => {
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        syncAt(2, {
          problemId: "p1",
          pendingHintRequest: PENDING_HINT,
          executionInProgress: true,
          executionStartedBy: { displayName: "Bob", executionType: "run" },
        }),
      );
    });

    expect(allLiveText()).not.toMatch(/hint/i);
    expect(allLiveText()).not.toContain("Bob");
  });
});
