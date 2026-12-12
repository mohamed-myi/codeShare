import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JoinPage } from "../pages/JoinPage.js";

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn() };
});

const { mockCheckRoom } = vi.hoisted(() => ({ mockCheckRoom: vi.fn() }));
vi.mock("../lib/api.js", () => ({
  checkRoom: (...args: unknown[]) => mockCheckRoom(...args),
}));

function renderJoinPage() {
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz"]}>
      <Routes>
        <Route path="/room/:roomCode" element={<JoinPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockCheckRoom.mockReset();
});

describe("JoinPage invite line and connection error edge cases", () => {
  it("treats a whitespace-only host name as no host name", async () => {
    mockCheckRoom.mockResolvedValueOnce({
      exists: true,
      mode: "collaboration",
      userCount: 1,
      maxUsers: 2,
      hostDisplayName: "   ",
    });
    renderJoinPage();

    expect(
      await screen.findByText(/^you[’']re invited to pair on a problem\.$/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/invited you to pair/i)).toBeNull();
  });

  it("announces the connection error with role=alert", async () => {
    mockCheckRoom.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderJoinPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn[’']t reach codeshare/i);
  });

  it("shows the checking state again while a retry is in flight", async () => {
    const user = userEvent.setup();
    mockCheckRoom
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockReturnValueOnce(new Promise(() => {}));
    renderJoinPage();

    await user.click(await screen.findByRole("button", { name: /retry/i }));

    expect(await screen.findByText(/checking room/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });
});

describe("JoinPage checks the room response with Zod (R-1)", () => {
  it("falls back to the generic invite line when hostDisplayName is not a string", async () => {
    mockCheckRoom.mockResolvedValueOnce({
      exists: true,
      mode: "collaboration",
      userCount: 1,
      maxUsers: 2,
      hostDisplayName: 42,
    });
    renderJoinPage();

    expect(
      await screen.findByText(/^you[’']re invited to pair on a problem\.$/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /display name/i })).toBeInTheDocument();
  });

  it("falls back to the generic invite line when hostDisplayName is too long", async () => {
    mockCheckRoom.mockResolvedValueOnce({
      exists: true,
      mode: "collaboration",
      userCount: 1,
      maxUsers: 2,
      hostDisplayName: "x".repeat(31),
    });
    renderJoinPage();

    expect(
      await screen.findByText(/^you[’']re invited to pair on a problem\.$/i),
    ).toBeInTheDocument();
  });

  it("shows the connection error, not 'Room not found', for a null body", async () => {
    mockCheckRoom.mockResolvedValueOnce(null);
    renderJoinPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn[’']t reach codeshare/i);
    expect(screen.queryByText(/room not found/i)).toBeNull();
  });

  it("shows the connection error when exists is not a boolean", async () => {
    mockCheckRoom.mockResolvedValueOnce({ exists: "yes", userCount: 1, maxUsers: 2 });
    renderJoinPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn[’']t reach codeshare/i);
    expect(screen.queryByText(/room not found/i)).toBeNull();
  });
});
