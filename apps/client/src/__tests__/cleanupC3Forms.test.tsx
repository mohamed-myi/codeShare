import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HomePage } from "../pages/HomePage.js";
import { JoinPage } from "../pages/JoinPage.js";

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

const { mockCreateRoom, mockCheckRoom } = vi.hoisted(() => ({
  mockCreateRoom: vi.fn(),
  mockCheckRoom: vi.fn(),
}));
vi.mock("../lib/api.js", () => ({
  createRoom: (...args: unknown[]) => mockCreateRoom(...args),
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
  mockNavigate.mockReset();
  mockCreateRoom.mockReset();
  mockCheckRoom.mockReset();
  sessionStorage.clear();
});

describe("c3 entry 7: a repeated failed submit is announced again", () => {
  it("mounts a new alert on Home for a second empty-name submit", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    const submit = screen.getByTestId("create-room-button");

    await user.click(submit);
    const first = await screen.findByRole("alert");
    await user.click(submit);
    const second = await screen.findByRole("alert");

    expect(second).toHaveTextContent(first.textContent ?? "");
    expect(second).not.toBe(first);
    expect(first.isConnected).toBe(false);
  });

  it("mounts a new alert on Join for a second empty-name submit", async () => {
    mockCheckRoom.mockResolvedValue({
      exists: true,
      mode: "collaboration",
      userCount: 1,
      maxUsers: 2,
    });
    const user = userEvent.setup();
    renderJoinPage();
    const submit = await screen.findByTestId("join-room-button");

    await user.click(submit);
    const first = await screen.findByRole("alert");
    await user.click(submit);
    const second = await screen.findByRole("alert");

    expect(second).toHaveTextContent(first.textContent ?? "");
    expect(second).not.toBe(first);
    expect(first.isConnected).toBe(false);
  });
});

describe("c3 entry 12: the mode description can wrap", () => {
  it("gives the description whitespace-normal and no truncate", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("combobox", { name: "Room mode" }));
    const description = screen.getByText("One person interviews, the other solves.");

    expect(description).toHaveClass("whitespace-normal");
    expect(description).not.toHaveClass("truncate");
  });
});

describe("c3 entry 13: Join page copy uses straight apostrophes", () => {
  it("says Couldn't reach CodeShare with a straight apostrophe", async () => {
    mockCheckRoom.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderJoinPage();

    expect(await screen.findByText("Couldn't reach CodeShare")).toBeInTheDocument();
  });

  it("says You're invited to pair on a problem. with a straight apostrophe", async () => {
    mockCheckRoom.mockResolvedValueOnce({
      exists: true,
      mode: "collaboration",
      userCount: 1,
      maxUsers: 2,
      hostDisplayName: null,
    });
    renderJoinPage();

    expect(await screen.findByText("You're invited to pair on a problem.")).toBeInTheDocument();
  });
});
