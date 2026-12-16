import type { RoomMode, RoomUser } from "@codeshare/shared";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClientRoomState, initialRoomState } from "../reducers/roomReducer.ts";
import { renderWithRoute } from "./utils/render-with-router.tsx";

const mocks = vi.hoisted(() => ({
  room: { state: null as unknown as ClientRoomState },
  socket: { connected: true, connectionError: null as string | null },
  passThrough: ({ children }: { children: ReactNode }) => children,
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => mocks.room }));
vi.mock("../hooks/useSocket.ts", () => ({ useSocket: () => mocks.socket }));
vi.mock("../providers/SocketProvider.tsx", () => ({ SocketProvider: mocks.passThrough }));
vi.mock("../providers/RoomProvider.tsx", () => ({ RoomProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({ YjsProvider: mocks.passThrough }));
vi.mock("../lib/logger.ts", () => ({ getBrowserLogger: () => mocks.logger }));

import { Header } from "../components/Header.tsx";
import { RoomCodeModal } from "../components/RoomCodeModal.tsx";
import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";

const ROOM_CODE = "abc-xyz";
const INVITE_URL = `${window.location.origin}/room/${ROOM_CODE}`;

const alice: RoomUser = { id: "u-alice", displayName: "Alice", role: "peer", connected: true };
const blair: RoomUser = { id: "u-blair", displayName: "Blair", role: "peer", connected: true };

const writeText = vi.fn();

/** True when some live region or alert holds the text, so a screen reader hears it. */
function isAnnounced(text: string): boolean {
  const regions = document.querySelectorAll(
    '[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"]',
  );
  return Array.from(regions).some((region) => region.textContent?.includes(text));
}

function renderHeader({
  mode = "collaboration",
  users = [alice, blair],
  currentUserId = alice.id,
}: {
  mode?: RoomMode;
  users?: RoomUser[];
  currentUserId?: string;
} = {}) {
  return render(
    <MemoryRouter initialEntries={[`/room/${ROOM_CODE}/session`]}>
      <NoticeProvider>
        <Header
          roomCode={ROOM_CODE}
          mode={mode}
          users={users}
          connected={true}
          currentUserId={currentUserId}
        />
      </NoticeProvider>
    </MemoryRouter>,
  );
}

function renderSession(state: Partial<ClientRoomState>) {
  mocks.room.state = { ...initialRoomState, roomCode: ROOM_CODE, ...state };
  mocks.socket.connected = true;
  mocks.socket.connectionError = null;
  return renderWithRoute(<RoomSessionPage />, {
    path: "/room/:roomCode/session",
    initialEntry: `/room/${ROOM_CODE}/session`,
  });
}

function setShare(share: ((data: ShareData) => Promise<void>) | undefined) {
  if (share) {
    Object.defineProperty(navigator, "share", { value: share, configurable: true, writable: true });
  } else {
    delete (navigator as { share?: unknown }).share;
  }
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
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  setShare(undefined);
  sessionStorage.clear();
});

describe("AC-F7 invite link in the waiting banner", () => {
  it("shows a Copy invite link button while the host waits alone", () => {
    renderSession({ users: [alice], currentUserId: alice.id });

    const banner = screen.getByTestId("waiting-banner");
    expect(within(banner).getByRole("button", { name: /copy invite link/i })).toBeInTheDocument();
  });

  it("copies the room's invite link", async () => {
    renderSession({ users: [alice], currentUserId: alice.id });

    fireEvent.click(screen.getByRole("button", { name: /copy invite link/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(INVITE_URL));
  });

  it("shows no invite button once a partner is connected", () => {
    renderSession({ users: [alice, blair], currentUserId: alice.id });

    expect(screen.queryByRole("button", { name: /copy invite link/i })).not.toBeInTheDocument();
  });

  it("labels the header room code control Share", () => {
    renderHeader();

    const control = screen.getByTestId("room-code");
    expect(control.tagName).toBe("BUTTON");
    expect(control).toHaveAccessibleName(/share/i);
    expect(control).toHaveTextContent(/share/i);
  });
});

describe("AC-F50 waiting for partner shows once", () => {
  it("shows the waiting text only in the banner", () => {
    renderSession({ users: [alice], currentUserId: alice.id });

    const matches = screen.getAllByText(/waiting for partner/i);
    expect(matches).toHaveLength(1);
    expect(screen.getByTestId("waiting-banner")).toContainElement(matches[0] ?? null);
  });

  it("has no waiting text in the header", () => {
    renderHeader({ users: [alice] });

    expect(screen.getByTestId("room-header")).not.toHaveTextContent(/waiting for partner/i);
  });
});

describe("AC-F74 Copied feedback", () => {
  function renderModal() {
    return render(
      <NoticeProvider>
        <RoomCodeModal isOpen={true} onClose={vi.fn()} roomCode={ROOM_CODE} />
      </NoticeProvider>,
    );
  }

  it("shows and announces Copied after copying the room code", async () => {
    renderModal();
    const button = screen.getByTestId("copy-code-button");
    expect(button).not.toHaveTextContent(/copied/i);

    fireEvent.click(button);

    await waitFor(() =>
      expect(screen.getByTestId("copy-code-button")).toHaveTextContent(/copied/i),
    );
    expect(isAnnounced("Copied")).toBe(true);
  });

  it("shows and announces Copied after copying the shareable link", async () => {
    renderModal();
    const button = screen.getByTestId("copy-url-button");
    expect(button).not.toHaveTextContent(/copied/i);

    fireEvent.click(button);

    await waitFor(() => expect(screen.getByTestId("copy-url-button")).toHaveTextContent(/copied/i));
    expect(isAnnounced("Copied")).toBe(true);
  });

  it("keeps an accessible name on each copy button", () => {
    renderModal();

    expect(screen.getByTestId("copy-code-button")).toHaveAccessibleName(/copy|copied/i);
    expect(screen.getByTestId("copy-url-button")).toHaveAccessibleName(/copy|copied/i);
  });

  it("does not show Copied when the copy fails", async () => {
    writeText.mockRejectedValueOnce(new Error("clipboard denied"));
    renderModal();

    fireEvent.click(screen.getByTestId("copy-code-button"));

    await waitFor(() => expect(mocks.logger.warn).toHaveBeenCalled());
    expect(screen.getByTestId("copy-code-button")).not.toHaveTextContent(/copied/i);
    expect(isAnnounced("Copied")).toBe(false);
  });

  it("shows and announces Copied on the invite button in the waiting banner", async () => {
    renderSession({ users: [alice], currentUserId: alice.id });
    expect(isAnnounced("Copied")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /copy invite link/i }));

    await waitFor(() => expect(screen.getByTestId("waiting-banner")).toHaveTextContent(/copied/i));
    expect(isAnnounced("Copied")).toBe(true);
  });
});

describe("AC-F79 navigator.share", () => {
  /** Opens the share control; when it opens a dialog first, presses that dialog's Share button. */
  async function openShareControl(share: ReturnType<typeof vi.fn>) {
    await act(async () => {
      fireEvent.click(screen.getByTestId("room-code"));
    });
    if (share.mock.calls.length > 0) return;
    const dialog = screen.queryByRole("dialog");
    if (!dialog) return;
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: /^share/i }));
    });
  }

  it("calls navigator.share with the invite link when the browser supports it", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setShare(share);
    renderHeader();

    await openShareControl(share);

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ url: INVITE_URL }));
  });

  it("falls back to the copy controls when navigator.share is missing", () => {
    renderHeader();

    fireEvent.click(screen.getByTestId("room-code"));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByTestId("copy-url-button")).toBeInTheDocument();
  });

  it("shows no error when the person cancels the share sheet", async () => {
    const share = vi.fn().mockRejectedValue(new DOMException("Share canceled", "AbortError"));
    setShare(share);
    renderHeader();

    await openShareControl(share);

    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("AC-F36 offline presence", () => {
  const offlineBlair: RoomUser = { ...blair, connected: false };

  it("shows the word offline next to an offline person", () => {
    renderHeader({ users: [alice, offlineBlair] });

    const header = screen.getByTestId("room-header");
    expect(within(header).getByText(/^offline$/i)).toBeInTheDocument();
  });

  it("does not show offline for connected people", () => {
    renderHeader({ users: [alice, blair] });

    expect(within(screen.getByTestId("room-header")).queryByText(/^offline$/i)).toBeNull();
  });

  it("gives each presence dot a screen reader label with the name and state", () => {
    renderHeader({ users: [alice, offlineBlair] });

    expect(screen.getByLabelText(/blair.*offline/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/alice.*(online|connected)/i)).toBeInTheDocument();
  });

  it("draws the offline dot hollow and different from the online dot", () => {
    renderHeader({ users: [alice, offlineBlair] });

    const offlineDot = screen.getByLabelText(/blair.*offline/i);
    const onlineDot = screen.getByLabelText(/alice.*(online|connected)/i);
    expect(offlineDot.className).toMatch(/\bborder\b|\bborder-/);
    expect(offlineDot.className).not.toMatch(/bg-\[var\(--color-success\)\]/);
    expect(offlineDot.className).not.toBe(onlineDot.className);
  });
});

describe("AC-F59 full mode name", () => {
  it("writes Collaboration in full in the header", () => {
    renderHeader({ mode: "collaboration" });

    const header = screen.getByTestId("room-header");
    expect(within(header).getByText("Collaboration")).toBeInTheDocument();
    expect(within(header).queryByText("Collab")).toBeNull();
  });
});

describe("AC-F60 role badge text size", () => {
  const interviewer: RoomUser = { ...alice, role: "interviewer" };
  const candidate: RoomUser = { ...blair, role: "candidate" };

  function fontSizeAtLeast12(className: string): boolean {
    const pixel = className.match(/\btext-\[(\d+(?:\.\d+)?)px\]/);
    if (pixel) return Number(pixel[1]) >= 12;
    const rem = className.match(/\btext-\[(\d+(?:\.\d+)?)rem\]/);
    if (rem) return Number(rem[1]) >= 0.75;
    return /\btext-(xs|sm|base|lg|xl)\b|\btext-\[var\(--(text|font-size)-/.test(className);
  }

  it("uses text of at least 12px for both role badges", () => {
    renderHeader({ mode: "interview", users: [interviewer, candidate] });

    for (const testId of ["role-badge-interviewer", "role-badge-candidate"]) {
      const badge = screen.getByTestId(testId);
      expect(badge.className).not.toMatch(/\btext-\[(10|11)px\]/);
      expect(fontSizeAtLeast12(badge.className)).toBe(true);
    }
  });
});
