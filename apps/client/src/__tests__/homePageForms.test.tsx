import { render, screen, waitFor, within } from "@testing-library/react";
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

function renderHomePage() {
  return render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  );
}

async function switchToJoinTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("tab-join"));
}

function nameInput(): HTMLInputElement {
  return screen.getByRole("textbox", { name: /display name/i }) as HTMLInputElement;
}

function roomCodeInput(): HTMLInputElement {
  return screen.getByTestId("room-code-input") as HTMLInputElement;
}

/** The visible text element (not an aria-label) that labels the given field. */
function visibleLabelTextFor(field: HTMLElement, text: RegExp): HTMLElement {
  const candidates = screen.getAllByText(text);
  const match = candidates.find((el) => {
    const label = el.closest("label");
    if (label && (label as HTMLLabelElement).control === field) return true;
    const labelledBy = field.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
    return labelledBy.some((id) => id && (el.id === id || el.closest(`[id="${id}"]`) !== null));
  });
  if (!match) throw new Error(`No visible label matching ${text} is linked to the field`);
  return match;
}

function describedByIds(field: HTMLElement): string[] {
  return (field.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
}

beforeEach(() => {
  mockNavigate.mockReset();
  mockCreateRoom.mockReset();
  mockCheckRoom.mockReset();
  mockCreateRoom.mockResolvedValue({ roomCode: "abc-xyz" });
  mockCheckRoom.mockResolvedValue({
    exists: true,
    mode: "collaboration",
    userCount: 1,
    maxUsers: 2,
  });
  sessionStorage.clear();
});

describe("AC-F14: Home fields have visible labels", () => {
  it("shows a visible Display name label above the field on the Create tab", () => {
    renderHomePage();
    const field = nameInput();
    const label = visibleLabelTextFor(field, /^display name$/i);
    expect(label).toBeVisible();
    // The label comes before the field in document order (above it).
    expect(label.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows a visible Room mode label on the Create tab", () => {
    renderHomePage();
    const actions = screen.getByTestId("home-actions");
    expect(within(actions).getByText(/^room mode$/i)).toBeVisible();
    expect(screen.getByRole("combobox", { name: /room mode/i })).toBeDefined();
  });

  it("shows visible Room code and Display name labels on the Join tab", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await switchToJoinTab(user);

    const code = roomCodeInput();
    const codeLabel = visibleLabelTextFor(code, /^room code$/i);
    expect(codeLabel).toBeVisible();
    expect(codeLabel.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const name = nameInput();
    const nameLabel = visibleLabelTextFor(name, /^display name$/i);
    expect(nameLabel).toBeVisible();
    expect(nameLabel.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("styles the Home labels like the Join page's Display Name label", async () => {
    mockCheckRoom.mockResolvedValueOnce({
      exists: true,
      mode: "collaboration",
      userCount: 1,
      maxUsers: 2,
    });
    const joinView = render(
      <MemoryRouter initialEntries={["/room/abc-xyz"]}>
        <Routes>
          <Route path="/room/:roomCode" element={<JoinPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: /display name/i })).toBeDefined();
    });
    const joinLabelClass = visibleLabelTextFor(nameInput(), /^display name$/i).className;
    expect(joinLabelClass).not.toBe("");
    joinView.unmount();

    renderHomePage();
    expect(visibleLabelTextFor(nameInput(), /^display name$/i).className).toBe(joinLabelClass);
    expect(within(screen.getByTestId("home-actions")).getByText(/^room mode$/i).className).toBe(
      joinLabelClass,
    );
  });
});

describe("AC-F15: Enter submits the Home form", () => {
  it("Enter in the display name field creates a room", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await user.type(nameInput(), "Alice{Enter}");

    await waitFor(() => {
      expect(mockCreateRoom).toHaveBeenCalledWith("collaboration", "Alice");
      expect(mockNavigate).toHaveBeenCalledWith("/room/abc-xyz/session");
    });
    expect(mockCreateRoom).toHaveBeenCalledTimes(1);
  });

  it("Enter in the display name field on the Join tab joins the room", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await switchToJoinTab(user);
    await user.type(roomCodeInput(), "abcxyz");
    await user.type(nameInput(), "Alice{Enter}");

    await waitFor(() => {
      expect(mockCheckRoom).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith("/room/abc-xyz/session");
    });
    expect(mockCheckRoom.mock.calls[0]?.[0]).toBe("abc-xyz");
    expect(mockCreateRoom).not.toHaveBeenCalled();
  });

  it("Enter in the room code field on the Join tab joins the room", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await switchToJoinTab(user);
    await user.type(nameInput(), "Alice");
    await user.type(roomCodeInput(), "abcxyz{Enter}");

    await waitFor(() => {
      expect(mockCheckRoom).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith("/room/abc-xyz/session");
    });
  });
});

describe("AC-F72: Create and Join stay enabled and validate the name on submit", () => {
  it("Create room is enabled while the name is empty", () => {
    renderHomePage();
    expect(screen.getByTestId("create-room-button")).toBeEnabled();
  });

  it("Join room is enabled while the name and code are empty", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await switchToJoinTab(user);
    expect(screen.getByTestId("join-room-button")).toBeEnabled();
  });

  it("clicking Create room with an empty name shows the error and makes no request", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await user.click(screen.getByTestId("create-room-button"));

    expect(await screen.findByText("Enter a display name.")).toBeVisible();
    expect(mockCreateRoom).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only name as empty", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await user.type(nameInput(), "   ");
    await user.click(screen.getByTestId("create-room-button"));

    expect(await screen.findByText("Enter a display name.")).toBeVisible();
    expect(mockCreateRoom).not.toHaveBeenCalled();
  });

  it("pressing Enter with an empty name shows the error and makes no request", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await user.type(nameInput(), "{Enter}");

    expect(await screen.findByText("Enter a display name.")).toBeVisible();
    expect(mockCreateRoom).not.toHaveBeenCalled();
  });

  it("clicking Join room with a complete code and an empty name shows the error and makes no request", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await switchToJoinTab(user);
    await user.type(roomCodeInput(), "abcxyz");
    await user.click(screen.getByTestId("join-room-button"));

    expect(await screen.findByText("Enter a display name.")).toBeVisible();
    expect(mockCheckRoom).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("shows the empty-name error under the display name field", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await user.click(screen.getByTestId("create-room-button"));

    const error = await screen.findByText("Enter a display name.");
    expect(
      nameInput().compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      error.compareDocumentPosition(screen.getByTestId("create-room-button")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("AC-F16: Home errors are announced and linked to their field", () => {
  it("the display name field is not marked invalid before an error", () => {
    renderHomePage();
    expect(nameInput().getAttribute("aria-invalid")).not.toBe("true");
  });

  it("the empty-name error has role=alert and is linked to the display name field", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await user.click(screen.getByTestId("create-room-button"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Enter a display name.");
    expect(alert.id).not.toBe("");

    const field = nameInput();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(describedByIds(field)).toContain(alert.id);
  });

  it("the empty-name error on the Join tab is linked to the display name field", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await switchToJoinTab(user);
    await user.type(roomCodeInput(), "abcxyz");
    await user.click(screen.getByTestId("join-room-button"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Enter a display name.");
    const field = nameInput();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(describedByIds(field)).toContain(alert.id);
    expect(roomCodeInput().getAttribute("aria-invalid")).not.toBe("true");
  });

  it("a room-not-found error has role=alert and is linked to the room code field", async () => {
    mockCheckRoom.mockResolvedValueOnce({ exists: false });
    const user = userEvent.setup();
    renderHomePage();
    await switchToJoinTab(user);
    await user.type(roomCodeInput(), "abcxyz");
    await user.type(nameInput(), "Alice");
    await user.click(screen.getByTestId("join-room-button"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Room not found. Check the code and try again.");
    expect(alert.id).not.toBe("");

    const code = roomCodeInput();
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(describedByIds(code)).toContain(alert.id);
  });

  it("a create failure is shown with role=alert", async () => {
    mockCreateRoom.mockRejectedValueOnce(new Error("network"));
    const user = userEvent.setup();
    renderHomePage();
    await user.type(nameInput(), "Alice");
    await user.click(screen.getByTestId("create-room-button"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Failed to create room. Please try again.");
  });
});

describe("AC-F87: display name autofill", () => {
  it("the Create tab display name field has autocomplete=nickname", () => {
    renderHomePage();
    expect(nameInput()).toHaveAttribute("autocomplete", "nickname");
  });

  it("the Join tab display name field has autocomplete=nickname", async () => {
    const user = userEvent.setup();
    renderHomePage();
    await switchToJoinTab(user);
    expect(nameInput()).toHaveAttribute("autocomplete", "nickname");
  });
});
