import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HomePage } from "../pages/HomePage.js";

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

function nameInput(): HTMLInputElement {
  return screen.getByRole("textbox", { name: /display name/i }) as HTMLInputElement;
}

beforeEach(() => {
  mockNavigate.mockReset();
  mockCreateRoom.mockReset();
  mockCheckRoom.mockReset();
  sessionStorage.clear();
});

describe("Home form edge cases", () => {
  it("an incomplete room code shows an error linked to the code field and makes no request", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    await user.click(screen.getByTestId("tab-join"));
    await user.type(screen.getByTestId("room-code-input"), "abc");
    await user.type(nameInput(), "Alice{Enter}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Enter the room code, like abc-xyz.");
    const code = screen.getByTestId("room-code-input");
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(code.getAttribute("aria-describedby")).toBe(alert.id);
    expect(nameInput().getAttribute("aria-invalid")).not.toBe("true");
    expect(mockCheckRoom).not.toHaveBeenCalled();
  });

  it("with an empty code and an empty name, both fields show their error", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    await user.click(screen.getByTestId("tab-join"));
    await user.click(screen.getByTestId("join-room-button"));

    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual([
      "Enter the room code, like abc-xyz.",
      "Enter a display name.",
    ]);
    expect(mockCheckRoom).not.toHaveBeenCalled();
  });

  it("typing in the name field clears the empty-name error", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    await user.click(screen.getByTestId("create-room-button"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a display name.");

    await user.type(nameInput(), "A");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(nameInput().getAttribute("aria-invalid")).not.toBe("true");
    expect(nameInput().getAttribute("aria-describedby")).toBeNull();
  });

  it("pressing Enter twice while a create is in flight makes 1 request", async () => {
    let resolveCreate: (value: { roomCode: string }) => void = () => {};
    mockCreateRoom.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    await user.type(nameInput(), "Alice{Enter}");
    await user.type(nameInput(), "{Enter}");
    expect(mockCreateRoom).toHaveBeenCalledTimes(1);
    resolveCreate({ roomCode: "abc-xyz" });
  });
});
