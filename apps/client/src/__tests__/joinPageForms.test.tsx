import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

async function renderReadyJoinPage(roomCode = "abc-xyz") {
  mockCheckRoom.mockResolvedValue({
    exists: true,
    mode: "collaboration",
    userCount: 1,
    maxUsers: 2,
  });
  render(
    <MemoryRouter initialEntries={[`/room/${roomCode}`]}>
      <Routes>
        <Route path="/room/:roomCode" element={<JoinPage />} />
      </Routes>
    </MemoryRouter>,
  );
  return (await screen.findByRole("textbox", { name: /display name/i })) as HTMLInputElement;
}

beforeEach(() => {
  mockNavigate.mockReset();
  mockCheckRoom.mockReset();
  sessionStorage.clear();
});

describe("AC-F15: Enter submits the Join page form", () => {
  it("Enter in the display name field joins the room", async () => {
    const user = userEvent.setup();
    const field = await renderReadyJoinPage();
    await user.type(field, "Bob{Enter}");

    expect(sessionStorage.getItem("displayName")).toBe("Bob");
    expect(mockNavigate).toHaveBeenCalledWith("/room/abc-xyz/session");
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });
});

describe("AC-F72: the Join button stays enabled and validates the name on submit", () => {
  it("Join is enabled while the name is empty", async () => {
    await renderReadyJoinPage();
    expect(screen.getByTestId("join-room-button")).toBeEnabled();
  });

  it("clicking Join with an empty name shows the error under the field and does not join", async () => {
    const user = userEvent.setup();
    const field = await renderReadyJoinPage();
    await user.click(screen.getByTestId("join-room-button"));

    const error = await screen.findByText("Enter a display name.");
    expect(error).toBeVisible();
    expect(field.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("displayName")).toBeNull();
  });

  it("pressing Enter with a whitespace-only name shows the error and does not join", async () => {
    const user = userEvent.setup();
    const field = await renderReadyJoinPage();
    await user.type(field, "   {Enter}");

    expect(await screen.findByText("Enter a display name.")).toBeVisible();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("announces the empty-name error with role=alert (R-8)", async () => {
    const user = userEvent.setup();
    await renderReadyJoinPage();
    await user.click(screen.getByTestId("join-room-button"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a display name.");
  });
});

describe("AC-F87: display name autofill on the Join page", () => {
  it("the display name field has autocomplete=nickname", async () => {
    const field = await renderReadyJoinPage();
    expect(field).toHaveAttribute("autocomplete", "nickname");
  });
});
