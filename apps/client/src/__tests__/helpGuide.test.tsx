import type { RoomUser } from "@codeshare/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Header } from "../components/Header.tsx";

// AC-F47: the room header has a "?" button that opens a short guide covering the 2 modes,
// the hint rule, Run and Submit, the roles and the shortcuts.
// R-7: the guide renders inside the shared dialog (focus inside, Escape, focus return,
// heading as the accessible name). R-8: the icon-only "?" button has an accessible name.
// AC-F6: below 640px the menu holds Help.

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn() };
});

function evaluateQuery(query: string, width: number): boolean {
  return query.split(",").some((part) =>
    part
      .trim()
      .toLowerCase()
      .split(/\s+and\s+/)
      .every((condition) => {
        const c = condition.trim();
        if (c === "" || c === "screen" || c === "all" || c === "only screen") return true;
        const m = /^\((min|max)-width\s*:\s*([\d.]+)(px|em|rem)\)$/.exec(c);
        if (m) {
          const px = Number(m[2]) * (m[3] === "px" ? 1 : 16);
          return m[1] === "min" ? width >= px : width <= px;
        }
        const range = /^\(width\s*(<=|>=|<|>)\s*([\d.]+)(px|em|rem)\)$/.exec(c);
        if (range) {
          const px = Number(range[2]) * (range[3] === "px" ? 1 : 16);
          if (range[1] === "<") return width < px;
          if (range[1] === "<=") return width <= px;
          if (range[1] === ">") return width > px;
          return width >= px;
        }
        return false;
      }),
  );
}

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: evaluateQuery(query, width),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  );
}

const PEERS: RoomUser[] = [
  { id: "u1", displayName: "Alice", role: "peer", connected: true },
  { id: "u2", displayName: "Bob", role: "peer", connected: true },
];

const INTERVIEW_USERS: RoomUser[] = [
  { id: "u1", displayName: "Alice", role: "interviewer", connected: true },
  { id: "u2", displayName: "Bob", role: "candidate", connected: true },
];

function renderHeader(
  overrides: Partial<{
    mode: "collaboration" | "interview";
    connected: boolean;
    hintConsentSeconds: number;
  }> = {},
) {
  const mode = overrides.mode ?? "collaboration";
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Header
        roomCode="abc-xyz"
        mode={mode}
        users={mode === "interview" ? INTERVIEW_USERS : PEERS}
        connected={overrides.connected ?? true}
        currentUserId="u1"
        hintConsentSeconds={overrides.hintConsentSeconds}
        isProblemPicked
      />
    </MemoryRouter>,
  );
}

function helpButton() {
  return within(screen.getByTestId("room-header")).getByRole("button", { name: /help/i });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AC-F47: Help button in the room header", () => {
  it("shows a '?' button with an accessible name in the header", () => {
    setViewportWidth(1280);
    renderHeader();

    const button = helpButton();
    expect(button.tagName).toBe("BUTTON");
    expect(button.textContent ?? "").toContain("?");
  });

  it("shows the Help button in interview rooms too", () => {
    setViewportWidth(1280);
    renderHeader({ mode: "interview" });

    expect(helpButton()).toBeInTheDocument();
  });

  it("keeps Help available while disconnected", async () => {
    setViewportWidth(1280);
    renderHeader({ connected: false });

    const button = helpButton();
    expect(button).toBeEnabled();
    await userEvent.setup().click(button);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("does not show the guide before the button is pressed", () => {
    setViewportWidth(1280);
    renderHeader();

    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("AC-F47: Help guide content", () => {
  async function openGuide() {
    setViewportWidth(1280);
    renderHeader();
    await userEvent.setup().click(helpButton());
    return screen.getByRole("dialog");
  }

  it("covers the 2 modes", async () => {
    const dialog = await openGuide();
    expect(dialog).toHaveTextContent(/collaboration/i);
    expect(dialog).toHaveTextContent(/In Interview, the interviewer/);
    expect(dialog).toHaveTextContent(
      "Browser Back counts as a short disconnect. Your seat is held for a few minutes, and Forward in the same tab takes you back.",
    );
  });

  it("covers the hint rule", async () => {
    const dialog = await openGuide();
    expect(dialog).toHaveTextContent(/hint/i);
  });

  it.each([
    [1, "1 second"],
    [19, "19 seconds"],
    [undefined, "30 seconds"],
  ] as const)("explains consent for %s seconds and who controls AI", async (hintConsentSeconds, span) => {
    setViewportWidth(1280);
    renderHeader({ hintConsentSeconds });
    await userEvent.setup().click(helpButton());
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(
      `In Collaboration, when your partner is in the room, a hint needs both of you: one asks and the other has ${span} to approve. Alone, you get the hint at once. Easy problems allow 1, medium 2 and hard 3. Interview rooms have no hints.`,
    );
    expect(dialog).toHaveTextContent(
      "Every room has an AI interviewer. It watches the code, asks questions and gives a scorecard when you end it. In Collaboration either of you can start or end it. In Interview only the interviewer can.",
    );
  });

  it("covers Run and Submit", async () => {
    const dialog = await openGuide();
    expect(dialog).toHaveTextContent(/\brun\b/i);
    expect(dialog).toHaveTextContent(/\bsubmit\b/i);
  });

  it("covers the roles", async () => {
    const dialog = await openGuide();
    expect(dialog).toHaveTextContent(/interviewer/i);
    expect(dialog).toHaveTextContent(/candidate/i);
  });

  it("lists the Run and Submit shortcuts", async () => {
    const dialog = await openGuide();
    const text = dialog.textContent ?? "";
    expect(text).toMatch(/ctrl|cmd|⌘/i);
    expect(text).toMatch(/enter|↵/i);
    expect(text).toMatch(/shift|⇧/i);
  });
});

describe("AC-F47 with R-7: the guide uses the shared dialog", () => {
  it("is a modal dialog named by its heading", async () => {
    setViewportWidth(1280);
    renderHeader();
    await userEvent.setup().click(helpButton());

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    const heading = document.getElementById(labelledBy ?? "");
    expect(heading).not.toBeNull();
    expect(dialog).toContainElement(heading);
    expect(/^H[1-6]$/.test(heading?.tagName ?? "")).toBe(true);
    expect((heading?.textContent ?? "").trim().length).toBeGreaterThan(0);
  });

  it("moves focus inside on open", async () => {
    setViewportWidth(1280);
    renderHeader();
    await userEvent.setup().click(helpButton());

    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
  });

  it("starts at the heading so opening the guide doesn't scroll to the last button", async () => {
    setViewportWidth(1280);
    renderHeader();
    await userEvent.setup().click(helpButton());
    expect(screen.getByRole("heading", { name: "How this room works" })).toHaveFocus();
  });

  it("keeps Tab inside the guide", async () => {
    setViewportWidth(1280);
    renderHeader();
    const user = userEvent.setup();
    await user.click(helpButton());
    const dialog = screen.getByRole("dialog");

    for (let i = 0; i < 6; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    for (let i = 0; i < 6; i += 1) {
      await user.tab({ shift: true });
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
  });

  it("closes on Escape and returns focus to the Help button", async () => {
    setViewportWidth(1280);
    renderHeader();
    const user = userEvent.setup();
    const button = helpButton();
    await user.click(button);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("has a close control that closes it", async () => {
    setViewportWidth(1280);
    renderHeader();
    const user = userEvent.setup();
    await user.click(helpButton());

    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /close|got it|done/i }));

    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("AC-F47 with AC-F6: Help at phone width", () => {
  it("opens the guide from the header menu below 640px", async () => {
    setViewportWidth(375);
    renderHeader();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: /room menu/i }));
    await user.click(screen.getByRole("menuitem", { name: /help/i }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/hint/i);
    expect(dialog).toHaveTextContent(/submit/i);
  });
});
