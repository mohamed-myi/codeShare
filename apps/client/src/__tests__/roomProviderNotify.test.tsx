import { SocketEvents } from "@codeshare/shared";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// Design "Notices" and R-13: notify reaches the socket bindings; room state never notifies.

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({ socket: mocks.socket, connected: mocks.socket.connected }),
}));
vi.mock("../lib/logger.ts", () => ({ getBrowserLogger: () => mocks.logger }));
vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));
vi.mock("../providers/roomSocketBindings.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../providers/roomSocketBindings.ts")>();
  return { ...actual, createRoomSocketHandlers: vi.fn(actual.createRoomSocketHandlers) };
});

// The module doesn't exist until the feature is built, so it's loaded by path with its expected shape.
type NotifyInput = {
  kind: "error" | "info";
  text: string;
  action?: { label: string; onClick: () => void };
  isSticky?: boolean;
};
type NoticeModule = {
  NoticeProvider: (props: { children: ReactNode }) => ReactNode;
  useNotify: () => (input: NotifyInput) => unknown;
};
const NOTICE_MODULE_PATH = "../providers/NoticeProvider.tsx";
const { NoticeProvider } = (await import(/* @vite-ignore */ NOTICE_MODULE_PATH)) as NoticeModule;

import { RoomProvider } from "../providers/RoomProvider.tsx";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";

mocks.socket = createMockSocket();

function renderRoom() {
  return render(
    <NoticeProvider>
      <RoomProvider>
        <div data-testid="page" />
      </RoomProvider>
    </NoticeProvider>,
  );
}

function liveRegionText() {
  return Array.from(
    document.querySelectorAll('[aria-live="polite"], [role="status"], [role="alert"]'),
  )
    .map((region) => region.textContent ?? "")
    .join("");
}

type NotifyArg = { kind: "error" | "info"; text: string };

function passedNotify(): (input: NotifyArg) => unknown {
  const calls = vi.mocked(createRoomSocketHandlers).mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  const options = calls[calls.length - 1][0] as unknown as { notify?: unknown };
  expect(typeof options.notify).toBe("function");
  return options.notify as (input: NotifyArg) => unknown;
}

afterEach(() => {
  sessionStorage.clear();
  mocks.socket.reset();
  vi.mocked(createRoomSocketHandlers).mockClear();
});

describe("RoomProvider notices", () => {
  it("passes the room's notify into the socket bindings", () => {
    renderRoom();

    const notify = passedNotify();
    act(() => {
      notify({ kind: "info", text: "Hello from the bindings" });
    });

    expect(screen.getByText("Hello from the bindings")).toBeInTheDocument();
    expect(screen.getByTestId("page")).not.toContainElement(
      screen.getByText("Hello from the bindings"),
    );
  });

  it("shows no notice for room state sent on a join, a reload or a reconnect", () => {
    sessionStorage.setItem("displayName", "Alice");
    renderRoom();
    passedNotify();

    act(() => {
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(2, { problemId: "p1" }));
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(2, "p1"));
      mocks.socket.trigger("disconnect");
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { problemId: "p1" }));
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
    });

    expect(liveRegionText().trim()).toBe("");
  });
});
