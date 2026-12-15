import { SocketEvents } from "@codeshare/shared";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt } from "./utils/roomOrderFixtures.ts";

const socket = {
  ...createMockSocket(),
  io: { reconnection: vi.fn() },
  active: false,
  connect: vi.fn(),
  disconnect: vi.fn(),
};
vi.mock("socket.io-client", () => ({ io: () => socket }));
vi.mock("../providers/YjsProvider.tsx", () => ({
  YjsProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../lib/logger.ts", () => ({
  getBrowserLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  render(
    <MemoryRouter initialEntries={["/room/ABC-XYZ/session"]}>
      <span id="page-start" tabIndex={-1} />
      <Routes>
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />} />
      </Routes>
    </MemoryRouter>,
  );
});
afterEach(() => {
  sessionStorage.clear();
  socket.reset();
  socket.active = false;
  vi.clearAllMocks();
});
function refuse(code: string) {
  act(() =>
    socket.trigger(SocketEvents.EVENT_REJECTED, {
      event: SocketEvents.USER_JOIN,
      reason: "internal text",
      code,
      retryAfterSeconds: 61,
    }),
  );
}
describe("final join failures", () => {
  it.each([
    ["room_not_found", "Room not found"],
    ["rate_limited", "Too many join attempts"],
    ["join_unavailable", "Couldn't join the room"],
    ["unknown", "Couldn't join the room"],
  ])("shows a safe page on %s", (code, title) => {
    act(() => socket.trigger("connect"));
    const header = screen.getByTestId("room-header");
    expect(screen.getByTestId("room-code")).toHaveTextContent("abc-xyz");
    screen.getByTestId("copy-invite-button").focus();
    refuse(code);
    expect(screen.getByRole("heading", { name: title })).toHaveFocus();
    expect(screen.getByRole("alert")).not.toHaveTextContent("internal text");
    expect(screen.getByRole("link", { name: "Go to Home" })).toHaveAttribute("href", "/");
    expect(header).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dark mode" })).toBeNull();
    expect(socket.io.reconnection).toHaveBeenCalledWith(false);
    if (code === "rate_limited")
      expect(screen.getByRole("alert")).toHaveTextContent("Try again in 2 minutes.");
  });
  it("retries a join on demand, focusing Retry on the next failure", async () => {
    const user = userEvent.setup();
    act(() => socket.trigger("connect"));
    refuse("join_unavailable");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(document.getElementById("page-start")).toHaveFocus();
    expect(socket.emit).toHaveBeenCalledTimes(2);
    expect(socket.io.reconnection).toHaveBeenLastCalledWith(true);
    refuse("join_unavailable");
    expect(screen.getByRole("button", { name: "Retry" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    act(() => socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true)));
    expect(screen.getByTestId("room-header")).toBeVisible();
    expect(document.getElementById("page-start")).toHaveFocus();
  });
  it("keeps transport retries but allows manual connection retry after refusal", async () => {
    socket.active = true;
    act(() => socket.trigger("connect_error", new Error("offline")));
    expect(screen.getByTestId("reconnecting-banner")).toBeVisible();
    socket.active = false;
    act(() => socket.trigger("connect_error", new Error("unknown")));
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(socket.connect).toHaveBeenCalledOnce();
    act(() =>
      socket.trigger("connect_error", { data: { code: "rate_limited", retryAfterSeconds: 948 } }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Try again in 16 minutes.");
    expect(screen.getByRole("heading")).toHaveFocus();
  });
  it("reports an expired session to the invite gate", () => {
    const expired = vi.fn();
    window.addEventListener("codeshare:access-required", expired, { once: true });
    act(() => socket.trigger("connect_error", { data: { code: "access_required" } }));
    expect(expired).toHaveBeenCalledOnce();
  });
});

it("uses the route code and link in the Share dialog even before joining", async () => {
  await userEvent.setup().click(screen.getByTestId("room-code"));
  expect(await screen.findByTestId("modal-room-code")).toHaveTextContent("abc-xyz");
  expect(screen.getByTestId("modal-share-url")).toHaveTextContent(
    `${window.location.origin}/room/abc-xyz`,
  );
});
it("shares the lowercase route link before the join result arrives", async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "share", { value: share, configurable: true });
  try {
    await userEvent.setup().click(screen.getByTestId("room-code"));
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({ url: `${window.location.origin}/room/abc-xyz` }),
    );
  } finally {
    Reflect.deleteProperty(navigator, "share");
  }
});
