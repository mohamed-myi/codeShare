import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimitedError } from "../lib/accessEvents.ts";
import { JoinPage } from "../pages/JoinPage.js";

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

const { mockCheckRoom } = vi.hoisted(() => ({ mockCheckRoom: vi.fn() }));
vi.mock("../lib/api.js", () => ({
  checkRoom: (...args: unknown[]) => mockCheckRoom(...args),
}));

const CONNECTION_ERROR = /couldn[’']t reach codeshare/i;
const GENERIC_INVITE = /^you[’']re invited to pair on a problem\.?$/i;

function renderJoinPage(roomCode = "abc-xyz") {
  return render(
    <MemoryRouter initialEntries={[`/room/${roomCode}`]}>
      <Routes>
        <Route path="/room/:roomCode" element={<JoinPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function openRoom(hostDisplayName?: string | null) {
  return {
    exists: true,
    mode: "collaboration",
    userCount: 1,
    maxUsers: 2,
    ...(hostDisplayName === undefined ? {} : { hostDisplayName }),
  };
}

beforeEach(() => {
  mockNavigate.mockReset();
  mockCheckRoom.mockReset();
  sessionStorage.clear();
});

describe("AC-F18: the Join page names the host in the invite line", () => {
  it("shows '<host> invited you to pair on a problem.' when the room info has a host name", async () => {
    mockCheckRoom.mockResolvedValueOnce(openRoom("Alice"));
    renderJoinPage();

    expect(await screen.findByText("Alice invited you to pair on a problem.")).toBeInTheDocument();
    expect(screen.queryByText(GENERIC_INVITE)).toBeNull();
  });

  it("shows the generic invite line when hostDisplayName is null", async () => {
    mockCheckRoom.mockResolvedValueOnce(openRoom(null));
    renderJoinPage();

    expect(await screen.findByText(GENERIC_INVITE)).toBeInTheDocument();
    expect(screen.queryByText(/invited you to pair/i)).toBeNull();
  });

  it("shows the generic invite line when hostDisplayName is absent", async () => {
    mockCheckRoom.mockResolvedValueOnce(openRoom());
    renderJoinPage();

    expect(await screen.findByText(GENERIC_INVITE)).toBeInTheDocument();
    expect(screen.queryByText(/invited you to pair/i)).toBeNull();
  });

  it("treats an empty host name as no host name", async () => {
    mockCheckRoom.mockResolvedValueOnce(openRoom(""));
    renderJoinPage();

    expect(await screen.findByText(GENERIC_INVITE)).toBeInTheDocument();
    expect(screen.queryByText(/invited you to pair/i)).toBeNull();
  });

  it("shows the invite line in an interview room too, alongside the join form", async () => {
    mockCheckRoom.mockResolvedValueOnce({ ...openRoom("Priya"), mode: "interview" });
    renderJoinPage();

    expect(await screen.findByText("Priya invited you to pair on a problem.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /display name/i })).toBeInTheDocument();
  });

  it("R-11: renders a host name that looks like HTML as plain text", async () => {
    const hostile = "<img src=x onerror=alert(1)>";
    mockCheckRoom.mockResolvedValueOnce(openRoom(hostile));
    const { container } = renderJoinPage();

    expect(
      await screen.findByText(`${hostile} invited you to pair on a problem.`),
    ).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("R-11: does not interpret markup tags in the host name", async () => {
    mockCheckRoom.mockResolvedValueOnce(openRoom("<b>Eve</b>"));
    const { container } = renderJoinPage();

    expect(
      await screen.findByText("<b>Eve</b> invited you to pair on a problem."),
    ).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
  });
});

describe("AC-F17: a failed request differs from a missing room", () => {
  it("shows 'Couldn't reach CodeShare' with a Retry button when the request fails on the network", async () => {
    mockCheckRoom.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderJoinPage();

    expect(await screen.findByText(CONNECTION_ERROR)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText("Room not found")).toBeNull();
    expect(screen.queryByRole("textbox", { name: /display name/i })).toBeNull();
  });

  it("shows the connection error, not 'Room not found', when the server returns an error status", async () => {
    mockCheckRoom.mockRejectedValueOnce(new Error("Failed to check room: 503"));
    renderJoinPage();

    expect(await screen.findByText(CONNECTION_ERROR)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText("Room not found")).toBeNull();
  });

  it("does not show internal error text from the failed request", async () => {
    mockCheckRoom.mockRejectedValueOnce(new Error("Failed to check room: 503"));
    renderJoinPage();

    await screen.findByText(CONNECTION_ERROR);
    expect(screen.queryByText(/503/)).toBeNull();
    expect(screen.queryByText(/Failed to check room/)).toBeNull();
  });

  it("Retry checks the room again and shows the join form when it succeeds", async () => {
    const user = userEvent.setup();
    mockCheckRoom
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(openRoom("Alice"));
    renderJoinPage("abc-xyz");

    await user.click(await screen.findByRole("button", { name: /retry/i }));

    expect(await screen.findByRole("textbox", { name: /display name/i })).toBeInTheDocument();
    expect(screen.getByText("Alice invited you to pair on a problem.")).toBeInTheDocument();
    expect(screen.queryByText(CONNECTION_ERROR)).toBeNull();
    expect(mockCheckRoom).toHaveBeenCalledTimes(2);
    expect(mockCheckRoom.mock.calls[1]?.[0]).toBe("abc-xyz");
  });

  it("Retry that finds no room shows 'Room not found', with no Retry", async () => {
    const user = userEvent.setup();
    mockCheckRoom
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ exists: false });
    renderJoinPage();

    await user.click(await screen.findByRole("button", { name: /retry/i }));

    expect(await screen.findByText("Room not found")).toBeInTheDocument();
    expect(screen.queryByText(CONNECTION_ERROR)).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  it("Retry that fails again keeps the connection error and the Retry button", async () => {
    const user = userEvent.setup();
    mockCheckRoom
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderJoinPage();

    await user.click(await screen.findByRole("button", { name: /retry/i }));

    await waitFor(() => expect(mockCheckRoom).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(CONNECTION_ERROR)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText("Room not found")).toBeNull();
  });
});

it("shows a retryable room limit without a network error", async () => {
  mockCheckRoom.mockRejectedValueOnce(
    new RateLimitedError("Too many attempts. Try again in 2 minutes."),
  );
  renderJoinPage();
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't check the room");
  expect(screen.getByRole("alert")).toHaveTextContent("Too many attempts. Try again in 2 minutes.");
  expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to Home" })).toHaveAttribute("href", "/");
});
