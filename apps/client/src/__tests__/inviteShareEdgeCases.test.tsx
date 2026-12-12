import type { RoomUser } from "@codeshare/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../lib/logger.ts", () => ({ getBrowserLogger: () => mocks.logger }));

import { Header } from "../components/Header.tsx";
import { RoomCodeModal } from "../components/RoomCodeModal.tsx";
import { Notice, NoticeProvider, useNotify } from "../providers/NoticeProvider.tsx";

const alice: RoomUser = { id: "u-alice", displayName: "Alice", role: "peer", connected: true };
const writeText = vi.fn();

function setShare(share: ((data: ShareData) => Promise<void>) | undefined) {
  if (share) {
    Object.defineProperty(navigator, "share", { value: share, configurable: true, writable: true });
  } else {
    delete (navigator as { share?: unknown }).share;
  }
}

function renderHeader() {
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session"]}>
      <NoticeProvider>
        <Header roomCode="abc-xyz" mode="collaboration" users={[alice]} connected={true} />
      </NoticeProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
    writable: true,
  });
  setShare(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  setShare(undefined);
});

describe("share control edge cases", () => {
  it("falls back to the copy dialog when navigator.share fails for a reason other than cancel", async () => {
    setShare(vi.fn().mockRejectedValue(new DOMException("Not allowed", "NotAllowedError")));
    renderHeader();

    await act(async () => {
      fireEvent.click(screen.getByTestId("room-code"));
    });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("copy-url-button")).toBeInTheDocument();
  });

  it("does not open the copy dialog after a successful share", async () => {
    setShare(vi.fn().mockResolvedValue(undefined));
    renderHeader();

    await act(async () => {
      fireEvent.click(screen.getByTestId("room-code"));
    });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the room code visible inside the Share control", () => {
    renderHeader();

    expect(screen.getByTestId("room-code")).toHaveTextContent("abc-xyz");
  });
});

describe("Copied feedback edge cases", () => {
  it("clears Copied after a short time", async () => {
    vi.useFakeTimers();
    render(<RoomCodeModal isOpen={true} onClose={vi.fn()} roomCode="abc-xyz" />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("copy-code-button"));
    });
    expect(screen.getByTestId("copy-code-button")).toHaveTextContent(/copied/i);

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("copy-code-button")).not.toHaveTextContent(/copied/i);
    expect(screen.getByTestId("copy-code-button")).toHaveAccessibleName("Copy room code");
  });

  it("shows Copied only on the button that was pressed", async () => {
    render(<RoomCodeModal isOpen={true} onClose={vi.fn()} roomCode="abc-xyz" />);

    fireEvent.click(screen.getByTestId("copy-url-button"));

    await waitFor(() => expect(screen.getByTestId("copy-url-button")).toHaveTextContent(/copied/i));
    expect(screen.getByTestId("copy-code-button")).not.toHaveTextContent(/copied/i);
  });
});

describe("alert region visibility", () => {
  it("exposes the alert region only while an error notice shows", () => {
    let notify: ReturnType<typeof useNotify> | null = null;
    function Capture() {
      notify = useNotify();
      return null;
    }
    render(
      <NoticeProvider>
        <Capture />
      </NoticeProvider>,
    );
    expect(screen.queryByRole("alert")).toBeNull();

    act(() => notify?.({ kind: "error", text: "Room not found." }));

    expect(screen.getByRole("alert")).toHaveTextContent("Room not found.");
  });

  it("exposes the alert region while a state-bound error notice is rendered, and hides it after", () => {
    const { rerender } = render(
      <NoticeProvider>
        <Notice kind="error" text="Bound error" />
      </NoticeProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Bound error");

    rerender(<NoticeProvider>{null}</NoticeProvider>);

    expect(screen.queryByRole("alert")).toBeNull();
  });
});
