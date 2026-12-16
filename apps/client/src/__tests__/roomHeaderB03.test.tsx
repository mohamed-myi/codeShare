// Acceptance tests for b03-room-header (live-test-fixes): AC-H3a, AC-H3c, AC-H3d, AC-H3e
// (title only), AC-L48 and AC-L23, with R-8 and R-11. The sizes, overlap and hidden text of
// AC-H3b to AC-H3f are checked in the browser (e2e/tests/81-room-header.spec.ts, R-17).
//
// The header is rendered on its own with a router and a mocked socket, like
// roomNavEdgeCases.test.tsx. `matchMedia` is mocked from a viewport width, so the header picks
// its layout from the real query it asks for.

import type { RoomMode, RoomUser } from "@codeshare/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Header } from "../components/Header.tsx";
import { presenceClass, presenceColor } from "../lib/presenceColor.ts";

const mocks = vi.hoisted(() => {
  const socket = {
    emit: vi.fn(),
    io: { reconnection: () => {} },
    timeout: (_ms: number) => ({ emit: () => {} }),
  };
  return { socket: { socket, connected: true, connectionError: null } };
});

vi.mock("../providers/SocketProvider.tsx", () => ({ useSocketContext: () => mocks.socket }));

// ---------------------------------------------------------------------------
// matchMedia from a viewport width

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

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Rendering

const ROOM_CODE = "abc-xyz";
const STARTED_AT = new Date(Date.now() - 754_000).toISOString();

const PEERS: RoomUser[] = [
  { id: "u1", displayName: "Alice", role: "peer", connected: true },
  { id: "u2", displayName: "Bob", role: "peer", connected: true },
];

const INTERVIEW_USERS: RoomUser[] = [
  { id: "u1", displayName: "Ivy", role: "interviewer", connected: true },
  { id: "u2", displayName: "Cara", role: "candidate", connected: true },
];

interface TimerFields {
  interviewStartedAt?: string | null;
  interviewEndedAt?: string | null;
  interviewElapsedMs?: number;
  interviewTargetMinutes?: number | null;
}

interface RenderOptions {
  width: number;
  mode?: RoomMode;
  users?: RoomUser[];
  currentUserId?: string;
  connected?: boolean;
  timer?: TimerFields;
  path?: "session" | "solve";
}

function renderHeader({
  width,
  mode = "collaboration",
  users = mode === "interview" ? INTERVIEW_USERS : PEERS,
  currentUserId = "u1",
  connected = true,
  timer = {
    interviewStartedAt: STARTED_AT,
    interviewElapsedMs: 754_000,
    interviewTargetMinutes: 10,
  },
  path = "session",
}: RenderOptions) {
  setViewportWidth(width);
  const route = path === "solve" ? "/room/:roomCode/session/solve" : "/room/:roomCode/session";
  const entry =
    path === "solve" ? `/room/${ROOM_CODE}/session/solve` : `/room/${ROOM_CODE}/session`;
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/" element={<div data-testid="home-page" />} />
        <Route
          path={route}
          element={
            <Header
              roomCode={ROOM_CODE}
              mode={mode}
              users={users}
              connected={connected}
              currentUserId={currentUserId}
              isProblemPicked={true}
              interviewTimer={mode === "interview" ? timer : undefined}
              onSetInterviewTarget={() => {}}
              onEndInterview={() => {}}
            />
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

function header() {
  return screen.getByTestId("room-header");
}

function isMenuHeader(): boolean {
  return within(header()).queryByRole("button", { name: "Room menu" }) !== null;
}

async function openMenu() {
  const user = userEvent.setup();
  await user.click(within(header()).getByRole("button", { name: "Room menu" }));
  return { user, menu: screen.getByRole("menu", { name: "Room menu" }) };
}

/** The open popup that holds the mode label, the people lines and the menu. */
function menuPopup(menu: HTMLElement): HTMLElement {
  const popup = menu.parentElement;
  if (!popup) throw new Error("The room menu has no popup around it");
  return popup;
}

/** The smallest elements in the popup, outside the menu, whose text has every part. */
function peopleLines(popup: HTMLElement, menu: HTMLElement, parts: string[]): HTMLElement[] {
  const matches = Array.from(popup.querySelectorAll<HTMLElement>("*")).filter(
    (element) =>
      !menu.contains(element) &&
      element !== menu &&
      parts.every((part) => (element.textContent ?? "").includes(part)),
  );
  return matches.filter(
    (element) => !matches.some((other) => other !== element && element.contains(other)),
  );
}

/** Text in the header bar itself, without the open menu popup. */
function headerBarText(): string {
  const clone = header().cloneNode(true) as HTMLElement;
  for (const node of Array.from(
    clone.querySelectorAll("[role='menu'], [data-testid='header-menu-label']"),
  )) {
    node.parentElement?.remove();
  }
  return clone.textContent ?? "";
}

// ---------------------------------------------------------------------------
// AC-H3a: where the menu header starts

describe("AC-H3a: the menu header starts below 840 px in Collaboration rooms and below 1280 px in interview rooms", () => {
  const CASES: { mode: RoomMode; width: number; expectMenu: boolean }[] = [
    { mode: "collaboration", width: 639, expectMenu: true },
    { mode: "collaboration", width: 640, expectMenu: true },
    { mode: "collaboration", width: 839, expectMenu: true },
    { mode: "collaboration", width: 840, expectMenu: false },
    { mode: "collaboration", width: 1279, expectMenu: false },
    { mode: "collaboration", width: 1280, expectMenu: false },
    { mode: "interview", width: 639, expectMenu: true },
    { mode: "interview", width: 640, expectMenu: true },
    { mode: "interview", width: 839, expectMenu: true },
    { mode: "interview", width: 840, expectMenu: true },
    { mode: "interview", width: 1279, expectMenu: true },
    { mode: "interview", width: 1280, expectMenu: false },
  ];

  for (const mode of ["collaboration", "interview"] as const) {
    it(`picks the header for each width in a ${mode} room`, () => {
      const modeLabel = mode === "interview" ? "Interview" : "Collaboration";
      const results = CASES.filter((item) => item.mode === mode).map(({ width, expectMenu }) => {
        const { unmount } = renderHeader({ width, mode });
        const bar = header();
        const result = {
          width,
          menu: isMenuHeader(),
          leaveInBar: within(bar).queryByRole("button", { name: "Leave room" }) !== null,
          helpInBar: within(bar).queryByRole("button", { name: "Help" }) !== null,
          modeLabelInBar: within(bar).queryByText(modeLabel) !== null,
        };
        unmount();
        return {
          result,
          expected: {
            width,
            menu: expectMenu,
            leaveInBar: !expectMenu,
            helpInBar: !expectMenu,
            modeLabelInBar: !expectMenu,
          },
        };
      });
      expect(results.map((item) => item.result)).toEqual(results.map((item) => item.expected));
    });
  }

  it("shows only the CodeShare link, Share, the timer, avatars and the menu button in an interview menu header", async () => {
    renderHeader({ width: 1000, mode: "interview" });
    const bar = header();

    expect(within(bar).getByRole("link", { name: "CodeShare" })).toBeInTheDocument();
    expect(
      within(bar).getByRole("button", { name: `Share room ${ROOM_CODE}` }),
    ).toBeInTheDocument();
    expect(within(bar).getByRole("timer")).toBeInTheDocument();
    expect(within(bar).getByTestId("interview-target")).toBeInTheDocument();
    expect(within(bar).getByRole("img", { name: "Cara, Candidate, online" })).toBeInTheDocument();
    expect(
      within(bar).getByRole("img", { name: "Ivy, Interviewer (you), online" }),
    ).toBeInTheDocument();
    for (const name of ["Back to Solver", "End interview", "Leave room", "Help"]) {
      expect(within(bar).queryByRole("button", { name })).toBeNull();
    }
    expect(within(bar).queryByRole("button", { name: /interview target/i })).toBeNull();
    expect(within(bar).queryByText("Interview")).toBeNull();

    const { menu } = await openMenu();
    const popup = menuPopup(menu);
    const label = within(popup).getByTestId("header-menu-label");
    expect(label).toHaveTextContent("Interview");
    // The mode label is the popup's first line.
    expect(popup.firstElementChild).toBe(label);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Back to Solver", "Change target", "End interview", "Leave room", "Help"]);
  });

  it("offers Add target in the menu when no target is set", async () => {
    renderHeader({
      width: 1000,
      mode: "interview",
      timer: {
        interviewStartedAt: STARTED_AT,
        interviewElapsedMs: 1000,
        interviewTargetMinutes: null,
      },
    });
    const { menu } = await openMenu();
    expect(within(menu).getByRole("menuitem", { name: "Add target" })).toBeInTheDocument();
  });

  it("shows Reconnecting... in the menu header at 640 px and wider while disconnected", () => {
    renderHeader({ width: 700, connected: false });
    expect(isMenuHeader()).toBe(true);
    expect(within(header()).getByText("Reconnecting...")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// AC-H3c: avatars

describe("AC-H3c: avatars in the menu header", () => {
  it("names each avatar with the name and state in a Collaboration room, and in its tooltip", () => {
    renderHeader({
      width: 375,
      users: [
        { id: "u1", displayName: "Alice", role: "peer", connected: true },
        { id: "u2", displayName: "bob", role: "peer", connected: false },
      ],
    });
    const bar = header();
    const alice = within(bar).getByRole("img", { name: "Alice, online" });
    const bob = within(bar).getByRole("img", { name: "bob, offline" });
    expect(alice).toHaveAttribute("title", "Alice, online");
    expect(bob).toHaveAttribute("title", "bob, offline");
    // The initial is the first character in upper case.
    expect(alice.textContent).toBe("A");
    expect(bob.textContent).toBe("B");
  });

  it("adds the role badge text in interview rooms", () => {
    renderHeader({
      width: 375,
      mode: "interview",
      users: [
        { id: "u1", displayName: "Alice", role: "interviewer", connected: true },
        { id: "u2", displayName: "Cara", role: "candidate", connected: false },
      ],
    });
    const bar = header();
    expect(
      within(bar).getByRole("img", { name: "Alice, Interviewer (you), online" }),
    ).toHaveAttribute("title", "Alice, Interviewer (you), online");
    expect(within(bar).getByRole("img", { name: "Cara, Candidate, offline" })).toHaveAttribute(
      "title",
      "Cara, Candidate, offline",
    );
  });

  it("names the candidate's own avatar with (you)", () => {
    renderHeader({ width: 375, mode: "interview", currentUserId: "u2" });
    const bar = header();
    expect(
      within(bar).getByRole("img", { name: "Cara, Candidate (you), online" }),
    ).toBeInTheDocument();
    expect(within(bar).getByRole("img", { name: "Ivy, Interviewer, online" })).toBeInTheDocument();
  });

  it("uses the first code point of the name, upper-cased and hidden from screen readers", () => {
    renderHeader({
      width: 375,
      users: [
        { id: "u1", displayName: "émile", role: "peer", connected: true },
        { id: "u2", displayName: "😀smile", role: "peer", connected: true },
      ],
    });
    const bar = header();
    const emile = within(bar).getByRole("img", { name: "émile, online" });
    const smile = within(bar).getByRole("img", { name: "😀smile, online" });
    expect(emile.textContent).toBe("É");
    expect(smile.textContent).toBe("😀");
    for (const avatar of [emile, smile]) {
      const hidden = avatar.querySelector("[aria-hidden='true']");
      expect(hidden?.textContent).toBe(avatar.textContent);
    }
  });

  it("colors each avatar with the person's presence color, filled online and hollow offline", () => {
    renderHeader({
      width: 375,
      users: [
        { id: "u1", displayName: "Alice", role: "peer", connected: true },
        { id: "u2", displayName: "Bob", role: "peer", connected: false },
      ],
    });
    const bar = header();
    const alice = within(bar).getByRole("img", { name: "Alice, online" });
    const bob = within(bar).getByRole("img", { name: "Bob, offline" });

    expect(alice).toHaveClass(presenceClass(presenceColor("Alice")));
    expect(bob).toHaveClass(presenceClass(presenceColor("Bob")));

    expect(alice.className).toMatch(/bg-\[var\(--presence-color\)\]/);
    expect(bob.className).not.toMatch(/bg-\[var\(--presence-color\)\]/);
    expect(bob.className).toMatch(/(^|\s)border(\s|$)/);
    expect(bob.className).toMatch(/text-\[var\(--presence-color\)\]/);
  });

  it("shows no names, role badges or offline text in the menu header bar", () => {
    renderHeader({
      width: 1000,
      mode: "interview",
      users: [
        { id: "u1", displayName: "Ivy", role: "interviewer", connected: true },
        { id: "u2", displayName: "Cara", role: "candidate", connected: false },
      ],
    });
    const text = headerBarText();
    expect(text).not.toContain("Cara");
    expect(text).not.toContain("Ivy");
    expect(text).not.toContain("offline");
    expect(text).not.toContain("Candidate");
    expect(text).not.toContain("Interviewer");
  });

  it("renders a display name that looks like HTML as text (R-11)", () => {
    renderHeader({
      width: 375,
      users: [
        { id: "u1", displayName: "Alice", role: "peer", connected: true },
        { id: "u2", displayName: "<b>Eve</b>", role: "peer", connected: true },
      ],
    });
    const bar = header();
    const eve = within(bar).getByRole("img", { name: "<b>Eve</b>, online" });
    expect(eve.textContent).toBe("<");
    expect(bar.querySelector("b")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// AC-H3d: the people list in the open menu, and AC-L23: Home and End

describe("AC-H3d: the people lines in the open room menu", () => {
  it("lists each person on a line above the menu items, outside the menu", async () => {
    renderHeader({
      width: 375,
      mode: "interview",
      users: [
        { id: "u1", displayName: "Ivy", role: "interviewer", connected: true },
        { id: "u2", displayName: "Cara", role: "candidate", connected: false },
      ],
    });
    const { user, menu } = await openMenu();
    const popup = menuPopup(menu);
    const label = within(popup).getByTestId("header-menu-label");

    const caraLines = peopleLines(popup, menu, ["Cara", "Candidate", "offline"]).filter(
      (line) => !(line.textContent ?? "").includes("Ivy"),
    );
    const ivyLines = peopleLines(popup, menu, ["Ivy", "Interviewer"]).filter(
      (line) => !(line.textContent ?? "").includes("Cara"),
    );
    expect(caraLines.length).toBeGreaterThan(0);
    expect(ivyLines.length).toBeGreaterThan(0);

    for (const line of [...caraLines, ...ivyLines]) {
      expect(line.closest("[role='menu']")).toBeNull();
      expect(line.closest("[role='menuitem']")).toBeNull();
      expect(line).not.toHaveAttribute("role", "menuitem");
      // Between the mode label and the menu items.
      expect(label.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(line.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    for (const line of ivyLines) expect(line.textContent).not.toContain("offline");

    // No menu item is a person.
    for (const item of within(menu).getAllByRole("menuitem")) {
      expect(item.textContent).not.toMatch(/Cara|Ivy/);
    }

    // The arrow keys move between the menu items only and skip the people lines.
    const items = within(menu).getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(
      within(menu).getByRole("menuitemcheckbox", { name: "Dark mode" }),
    );
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[0]);
  });

  it("lists names without role text in a Collaboration room", async () => {
    renderHeader({
      width: 375,
      users: [
        { id: "u1", displayName: "Alice", role: "peer", connected: true },
        { id: "u2", displayName: "Bob", role: "peer", connected: false },
      ],
    });
    const { menu } = await openMenu();
    const popup = menuPopup(menu);
    const bobLines = peopleLines(popup, menu, ["Bob", "offline"]).filter(
      (line) => !(line.textContent ?? "").includes("Alice"),
    );
    const aliceLines = peopleLines(popup, menu, ["Alice"]).filter(
      (line) => !(line.textContent ?? "").includes("Bob"),
    );
    expect(bobLines.length).toBeGreaterThan(0);
    expect(aliceLines.length).toBeGreaterThan(0);
    for (const line of [...bobLines, ...aliceLines]) {
      expect(line.textContent).not.toMatch(/Interviewer|Candidate/);
      expect(line.closest("[role='menu']")).toBeNull();
    }
  });
});

describe("AC-L23: Home and End in the open room menu", () => {
  it("moves focus to the last item on End and the first item on Home", async () => {
    renderHeader({ width: 375, mode: "interview" });
    const { user, menu } = await openMenu();
    const items = within(menu).getAllByRole("menuitem");
    expect(items.length).toBeGreaterThan(2);

    await user.keyboard("{End}");
    expect(document.activeElement).toBe(
      within(menu).getByRole("menuitemcheckbox", { name: "Dark mode" }),
    );
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(items[0]);
    // The menu stays open.
    expect(screen.getByRole("menu", { name: "Room menu" })).toBeInTheDocument();
  });

  it("works from the middle of the menu in a Collaboration room", async () => {
    renderHeader({ width: 375, path: "solve" });
    const { user, menu } = await openMenu();
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(
      within(menu).getByRole("menuitemcheckbox", { name: "Dark mode" }),
    );
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(within(menu).getByRole("menuitem", { name: "Problems" }));
  });
});

// ---------------------------------------------------------------------------
// AC-H3e: full names in a tooltip in the full header

describe("AC-H3e: the full header keeps each full name in a tooltip", () => {
  const LONG_A = "Alexandria Montgomery-Whitaker";
  const LONG_B = "Bartholomew Fitzgerald-Ramsey";

  it("puts the full name in the name element's title in a Collaboration room", () => {
    renderHeader({
      width: 840,
      users: [
        { id: "u1", displayName: LONG_A, role: "peer", connected: true },
        { id: "u2", displayName: LONG_B, role: "peer", connected: false },
      ],
    });
    const bar = header();
    for (const name of [LONG_A, LONG_B]) {
      const element = bar.querySelector<HTMLElement>(`[title="${name}"]`);
      expect(element, `${name} has a title`).not.toBeNull();
      expect(element?.textContent).toBe(name);
    }
    // "offline" stays outside the name, so the name can shrink alone.
    expect(within(bar).getByText("offline")).toBeInTheDocument();
  });

  it("keeps the role badge outside the name in an interview room", () => {
    renderHeader({
      width: 1280,
      mode: "interview",
      users: [
        { id: "u1", displayName: LONG_A, role: "interviewer", connected: true },
        { id: "u2", displayName: LONG_B, role: "candidate", connected: true },
      ],
    });
    const bar = header();
    for (const name of [LONG_A, LONG_B]) {
      const element = bar.querySelector<HTMLElement>(`[title="${name}"]`);
      expect(element, `${name} has a title`).not.toBeNull();
      expect(element?.textContent).toBe(name);
    }
    expect(within(bar).getByTestId("role-badge-interviewer")).toHaveTextContent(
      "Interviewer (you)",
    );
    expect(within(bar).getByTestId("role-badge-candidate")).toHaveTextContent("Candidate");
  });
});

// ---------------------------------------------------------------------------
// AC-L48: timer and target text

describe("AC-L48: target text and the Target button", () => {
  it("shows Target 10 min with no slash before the start and 'time / 10 min' after it", () => {
    const before = renderHeader({
      width: 1280,
      mode: "interview",
      timer: { interviewStartedAt: null, interviewTargetMinutes: 10 },
    });
    const targetBefore = within(header()).getByTestId("interview-target");
    expect(targetBefore.textContent?.replace(/\s+/g, " ").trim()).toBe("Target 10 min");
    expect(within(header()).getByTestId("interview-timer").textContent).not.toContain("/");
    before.unmount();

    renderHeader({
      width: 1280,
      mode: "interview",
      timer: {
        interviewStartedAt: STARTED_AT,
        interviewElapsedMs: 754_000,
        interviewTargetMinutes: 10,
      },
    });
    const timer = within(header()).getByRole("timer");
    expect(timer.textContent).toMatch(/^\d+:\d{2}$/);
    const targetAfter = within(header()).getByTestId("interview-target");
    expect(targetAfter.textContent?.replace(/\s+/g, " ").trim()).toBe("/ 10 min");
    expect(targetAfter.textContent).not.toContain("Target");
  });

  it("shows the candidate the same text before the start", () => {
    renderHeader({
      width: 1280,
      mode: "interview",
      currentUserId: "u2",
      timer: { interviewStartedAt: null, interviewTargetMinutes: 25 },
    });
    expect(within(header()).getByTestId("interview-target").textContent?.trim()).toBe(
      "Target 25 min",
    );
    expect(within(header()).queryByRole("button", { name: /interview target/i })).toBeNull();
  });

  it("labels the Target button Add target with no target and keeps its accessible name", () => {
    renderHeader({
      width: 1280,
      mode: "interview",
      timer: { interviewStartedAt: null, interviewTargetMinutes: null },
    });
    const button = within(header()).getByRole("button", { name: "Add interview target" });
    expect(button.textContent?.trim()).toBe("Add target");
  });

  it("labels the Target button Change target with a target and keeps its accessible name", () => {
    renderHeader({
      width: 1280,
      mode: "interview",
      timer: {
        interviewStartedAt: STARTED_AT,
        interviewElapsedMs: 1000,
        interviewTargetMinutes: 10,
      },
    });
    const button = within(header()).getByRole("button", { name: "Change interview target" });
    expect(button.textContent?.trim()).toBe("Change target");
  });
});

describe("Theme controls", () => {
  it("switches the full header theme without emitting or moving focus", async () => {
    const user = userEvent.setup();
    renderHeader({ width: 1280 });
    const toggle = screen.getByRole("button", { name: "Dark mode", pressed: true });
    expect(toggle).toHaveAttribute("title", "Dark mode");
    expect(toggle.nextElementSibling).toBe(screen.getByRole("button", { name: "Help" }));
    expect(toggle.querySelector("svg.lucide-moon")).toHaveAttribute("aria-hidden", "true");
    await user.click(toggle);
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle.querySelector("svg.lucide-sun")).toHaveAttribute("aria-hidden", "true");
    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(mocks.socket.socket.emit).not.toHaveBeenCalled();
  });
  it("keeps the checkbox focused when switching in the room menu", async () => {
    renderHeader({ width: 375 });
    const { menu, user } = await openMenu();
    const item = within(menu).getByRole("menuitemcheckbox", { name: "Dark mode", checked: true });
    expect(item.previousElementSibling).toBe(within(menu).getByRole("menuitem", { name: "Help" }));
    expect(item.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    await user.keyboard("{End} ");
    expect(item).toHaveFocus();
    expect(item).toHaveAttribute("aria-checked", "false");
    expect(item.querySelector("svg")).toBeNull();
    await user.keyboard("{Enter}");
    expect(item).toHaveFocus();
    expect(item).toHaveAttribute("aria-checked", "true");
    expect(mocks.socket.socket.emit).not.toHaveBeenCalled();
  });
});
