/// <reference types="node" />

// Acceptance tests for longrun ux-fixes task t20-problem-filters.
// Covers AC-F52, AC-F25, AC-F53, AC-F26, AC-F28, R-7 and R-12.
//
// Client tests run without CSS, so the menu width (AC-F25) is asserted on the
// classes and index.css rules the menu uses, and the phone layout (AC-F26) on a
// mocked matchMedia (see SPEC "How each kind of criterion is tested").

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { type PendingHintRequest, type ProblemListItem, SocketEvents } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockNavigate = vi.hoisted(() => vi.fn());

const mockRoomState = vi.hoisted(() => ({
  state: {
    roomCode: "abc-xyz",
    mode: "collaboration" as "collaboration" | "interview",
    maxUsers: 2,
    users: [] as Array<{ id: string; displayName: string; role: string; connected: boolean }>,
    problemId: null as string | null,
    language: "python",
    hintsUsed: 0,
    hintLimit: 2,
    interviewerEnabled: false,
    interviewStartedAt: null as string | null,
    interviewEndedAt: null as string | null,
    pendingHintRequest: null as PendingHintRequest | null,
    customTestCases: [],
    submissionsUsed: 0,
    submissionLimit: 20,
    executionInProgress: false,
    createdAt: "",
    lastActivityAt: "",
    currentUserId: null as string | null,
    currentProblem: null,
    visibleTestCases: [],
    parameterNames: [],
    lastError: null as string | null,
    executionResult: null,
    importStatus: null as { status: string; message?: string } | null,
    hintTexts: [],
    streamingHintText: "",
    solution: null as string | null,
    isHintStreaming: false,
  },
  dispatch: vi.fn(),
}));

const mockProblems = vi.hoisted(() => ({
  problems: [] as ProblemListItem[],
  loading: false,
  error: null as string | null,
}));

const mockSocket = vi.hoisted(() => ({ emit: vi.fn() }));

vi.mock("../hooks/useRoom.ts", () => ({
  useRoom: () => mockRoomState,
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({ socket: mockSocket, connected: true }),
}));

vi.mock("../hooks/useProblems.ts", () => ({
  useProblems: () => mockProblems,
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ roomCode: "abc-xyz" }),
  };
});

import { ProblemsPage } from "../pages/ProblemsPage.tsx";

function item(
  id: string,
  slug: string,
  title: string,
  category: string,
  difficulty: ProblemListItem["difficulty"],
): ProblemListItem {
  return { id, slug, title, category, difficulty };
}

const PROBLEMS: ProblemListItem[] = [
  item("p-two-sum", "two-sum", "Two Sum", "Arrays & Hashing", "easy"),
  item("p-anagrams", "group-anagrams", "Group Anagrams", "Arrays & Hashing", "medium"),
  item("p-palindrome", "valid-palindrome", "Valid Palindrome", "Two Pointers", "easy"),
  item("p-invert", "invert-binary-tree", "Invert Binary Tree", "Trees", "easy"),
  item("p-climb", "climbing-stairs", "Climbing Stairs", "1-D Dynamic Programming", "easy"),
];

const LONGEST_CATEGORY = "1-D Dynamic Programming";

const INDEX_CSS = readFileSync(path.resolve(__dirname, "../index.css"), "utf8");

// ---------------------------------------------------------------------------
// matchMedia mock that evaluates width queries against a simulated viewport.

const PHONE_WIDTH = 375;
const DESKTOP_WIDTH = 1280;

function toPx(value: string, unit: string): number {
  const n = Number(value);
  return unit === "px" ? n : n * 16;
}

function evaluateCondition(condition: string, width: number): boolean {
  const c = condition.trim().toLowerCase();
  if (c === "" || c === "screen" || c === "all" || c === "only screen") return true;
  const m = /^\((min|max)-width\s*:\s*([\d.]+)(px|em|rem)\)$/.exec(c);
  if (m) {
    const px = toPx(m[2] ?? "0", m[3] ?? "px");
    return m[1] === "min" ? width >= px : width <= px;
  }
  const range = /^\(width\s*(<=|>=|<|>)\s*([\d.]+)(px|em|rem)\)$/.exec(c);
  if (range) {
    const px = toPx(range[2] ?? "0", range[3] ?? "px");
    switch (range[1]) {
      case "<":
        return width < px;
      case "<=":
        return width <= px;
      case ">":
        return width > px;
      default:
        return width >= px;
    }
  }
  return false;
}

function evaluateQuery(query: string, width: number): boolean {
  return query.split(",").some((part) => {
    let p = part.trim().toLowerCase();
    let negate = false;
    if (p.startsWith("not ")) {
      negate = true;
      p = p.slice(4);
    }
    const result = p.split(/\s+and\s+/).every((condition) => evaluateCondition(condition, width));
    return negate ? !result : result;
  });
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

// ---------------------------------------------------------------------------
// Helpers

function joinAsPeer(): void {
  mockRoomState.state.currentUserId = "user-1";
  mockRoomState.state.users = [
    { id: "user-1", displayName: "Alice", role: "peer", connected: true },
  ];
}

function rows(): HTMLElement[] {
  return screen.queryAllByTestId(/^problem-option-/);
}

function categoryCombobox(): HTMLElement {
  return screen.getByRole("combobox", { name: /categor/i });
}

function difficultyCombobox(): HTMLElement {
  return screen.getByRole("combobox", { name: /difficulty/i });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function noMatchesText(query: string): RegExp {
  return new RegExp(`No matches for [‘'"“]${escapeRegExp(query)}[’'"”]`);
}

function classTokens(el: Element): string[] {
  return (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

function cssRuleBodies(className: string): string[] {
  const re = new RegExp(`\\.${escapeRegExp(className)}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, "g");
  return [...INDEX_CSS.matchAll(re)].map((m) => m[1] ?? "");
}

function declares(el: Element, pattern: RegExp): boolean {
  return classTokens(el)
    .filter((cls) => !cls.includes(":") && !cls.includes("["))
    .some((cls) => cssRuleBodies(cls).some((body) => pattern.test(body)));
}

function isStickyAtPhoneWidth(el: Element): boolean {
  const tokens = classTokens(el);
  const style = el instanceof HTMLElement ? el.style.position : "";
  const sticky =
    style === "sticky" ||
    tokens.includes("sticky") ||
    tokens.some((t) => /^max-[^:]+:sticky$/.test(t));
  const unstuck = tokens.some((t) => /^max-[^:]+:(static|relative)$/.test(t));
  return sticky && !unstuck;
}

function stickyAncestor(el: Element): Element | null {
  let node: Element | null = el;
  while (node) {
    if (isStickyAtPhoneWidth(node)) return node;
    node = node.parentElement;
  }
  return null;
}

function renderPage() {
  return render(<ProblemsPage />);
}

beforeEach(() => {
  mockProblems.problems = PROBLEMS;
  mockProblems.loading = false;
  mockProblems.error = null;
  mockRoomState.state.mode = "collaboration";
  mockRoomState.state.interviewerEnabled = false;
  mockRoomState.state.interviewStartedAt = null;
  mockRoomState.state.interviewEndedAt = null;
  mockRoomState.state.problemId = null;
  mockRoomState.state.currentUserId = null;
  mockRoomState.state.users = [];
  mockRoomState.state.executionInProgress = false;
  mockRoomState.state.importStatus = null;
  mockSocket.emit.mockClear();
  mockNavigate.mockClear();
  setViewportWidth(DESKTOP_WIDTH);
});

afterEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
});

// ---------------------------------------------------------------------------

describe("AC-F52: Category default option", () => {
  it('shows "All categories" in the Category control when no category is chosen', () => {
    renderPage();
    expect(categoryCombobox()).toHaveTextContent("All categories");
  });

  it('lists "All categories" as the default option and not a bare "Category" option', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(categoryCombobox());
    const listbox = screen.getByRole("listbox");
    const options = within(listbox).getAllByRole("option");
    expect(options[0]).toHaveTextContent(/^All categories$/);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(within(listbox).queryByRole("option", { name: /^Category$/ })).toBeNull();
  });

  it('choosing "All categories" after a category shows every problem again', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(categoryCombobox());
    await user.click(screen.getByRole("option", { name: "Trees" }));
    await waitFor(() => expect(rows()).toHaveLength(1));

    await user.click(categoryCombobox());
    await user.click(screen.getByRole("option", { name: "All categories" }));
    await waitFor(() => expect(rows()).toHaveLength(PROBLEMS.length));
    expect(categoryCombobox()).toHaveTextContent("All categories");
  });
});

describe("AC-F25: Category menu width", () => {
  it("sizes the Category menu to its longest option instead of the trigger width", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(categoryCombobox());
    const listbox = screen.getByRole("listbox");
    expect(within(listbox).getByRole("option", { name: LONGEST_CATEGORY })).toBeInTheDocument();

    const tokens = classTokens(listbox);
    const MAX_CONTENT_CLASSES = new Set([
      "w-max",
      "min-w-max",
      "w-[max-content]",
      "min-w-[max-content]",
    ]);
    const maxContent =
      tokens.some((t) => MAX_CONTENT_CLASSES.has(t)) ||
      listbox.style.width === "max-content" ||
      listbox.style.minWidth === "max-content" ||
      declares(listbox, /(^|[;\s])(min-)?width\s*:\s*max-content/);

    const NOWRAP_CLASSES = new Set(["truncate", "whitespace-nowrap", "text-nowrap"]);
    const nowrapEl = (el: Element) =>
      classTokens(el).some((t) => NOWRAP_CLASSES.has(t)) ||
      (el instanceof HTMLElement && el.style.whiteSpace === "nowrap") ||
      declares(el, /white-space\s*:\s*nowrap/);
    const options = within(listbox).getAllByRole("option");
    const nowrap = nowrapEl(listbox) || options.every((o) => nowrapEl(o));
    const fixedWidth = tokens.some((t) => /^w-(full|\d|\[\d|px$|screen)/.test(t));

    expect(
      maxContent || (nowrap && !fixedWidth),
      `Category menu classes: "${listbox.getAttribute("class")}"`,
    ).toBe(true);
  });
});

describe("AC-F53: no-results state", () => {
  it('says "No matches for \'X\'" and reads "0 of <total>" when a search finds nothing', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole("textbox", { name: /search problems/i }), "zzzq");

    expect(await screen.findByText(noMatchesText("zzzq"))).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
    expect(screen.getAllByText(new RegExp(`\\b0 of ${PROBLEMS.length}\\b`)).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("No problems match your filters.")).toBeNull();
  });

  it('"Clear filters" clears the search and the filters and shows every problem', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(categoryCombobox());
    await user.click(screen.getByRole("option", { name: "Arrays & Hashing" }));
    await user.click(difficultyCombobox());
    await user.click(screen.getByRole("option", { name: "Easy" }));
    const search = screen.getByRole("textbox", { name: /search problems/i });
    await user.type(search, "zzzq");

    expect(await screen.findByText(noMatchesText("zzzq"))).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));

    await waitFor(() => expect(rows()).toHaveLength(PROBLEMS.length));
    expect(screen.getByRole("textbox", { name: /search problems/i })).toHaveValue("");
    expect(screen.queryByText(noMatchesText("zzzq"))).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("shows a query with regex characters or markup as plain text", async () => {
    const user = userEvent.setup();
    renderPage();
    const search = screen.getByRole("textbox", { name: /search problems/i });

    await user.type(search, "(a+");
    expect(await screen.findByText(noMatchesText("(a+"))).toBeInTheDocument();
    expect(rows()).toHaveLength(0);

    await user.clear(search);
    await user.type(search, "<b>bold</b>");
    expect(await screen.findByText(noMatchesText("<b>bold</b>"))).toBeInTheDocument();
    expect(document.querySelector("[data-testid='problems-page'] b")).toBeNull();
  });
});

describe("AC-F26: filters at phone width", () => {
  it('hides Category and Difficulty behind a "Filters" button at phone width', async () => {
    setViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();

    expect(screen.getByRole("textbox", { name: /search problems/i })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /categor/i })).toBeNull();
    expect(screen.queryByRole("combobox", { name: /difficulty/i })).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Filters\b/ }));

    expect(categoryCombobox()).toBeInTheDocument();
    expect(difficultyCombobox()).toBeInTheDocument();
  });

  it("keeps the search box and the open filters sticky at phone width (AC-L14)", async () => {
    setViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();

    const search = screen.getByRole("textbox", { name: /search problems/i });
    expect(stickyAncestor(search), "search box should be inside a sticky element").not.toBeNull();

    await user.click(screen.getByRole("button", { name: /^Filters\b/ }));
    expect(stickyAncestor(categoryCombobox()), "Category should be sticky").not.toBeNull();
    expect(stickyAncestor(difficultyCombobox()), "Difficulty should be sticky").not.toBeNull();
  });

  it("filters the list from the phone filters", async () => {
    setViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: /^Filters\b/ }));
    await user.click(categoryCombobox());
    await user.click(screen.getByRole("option", { name: "Trees" }));

    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.getByTestId("problem-option-invert-binary-tree")).toBeInTheDocument();
  });

  it('shows the filters inline with no "Filters" button on a wide screen', () => {
    setViewportWidth(DESKTOP_WIDTH);
    renderPage();

    expect(categoryCombobox()).toBeInTheDocument();
    expect(difficultyCombobox()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Filters\b/ })).toBeNull();
  });
});

describe("AC-F28 and R-7: switch dialog", () => {
  it("names the problem, explains the reset and offers a Switch problem button", async () => {
    const user = userEvent.setup();
    joinAsPeer();
    mockRoomState.state.problemId = "p-two-sum";
    renderPage();

    await user.click(screen.getByTestId("problem-option-group-anagrams"));

    const dialog = await screen.findByRole("dialog", { name: "Switch to Group Anagrams?" });
    // R-7: rendered by the shared dialog component (through ConfirmDialog).
    expect(dialog).toHaveAttribute("data-testid", "confirm-dialog");
    expect(
      within(dialog).getByText(
        "This resets the shared code, test cases and hints for both of you.",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(mockSocket.emit).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Switch problem" }));

    expect(mockSocket.emit).toHaveBeenCalledWith(SocketEvents.PROBLEM_SELECT, {
      problemId: "p-anagrams",
    });
    expect(mockNavigate).toHaveBeenCalledWith("/room/abc-xyz/session/solve");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([
    [
      "collaboration",
      false,
      false,
      true,
      "This resets the shared code, test cases and hints for both of you. The AI interviewer starts again on the new problem.",
    ],
    [
      "interview",
      false,
      false,
      false,
      "This resets the shared code and test cases for both of you.",
    ],
    [
      "interview",
      true,
      false,
      true,
      "This resets the shared code and test cases for both of you. The timer keeps running. The AI interviewer starts again on the new problem.",
    ],
    ["interview", true, true, true, "This resets the shared code and test cases for both of you."],
  ] as const)("explains a switch in %s, started %s ended %s AI %s", async (mode, started, ended, ai, text) => {
    const user = userEvent.setup();
    joinAsPeer();
    Object.assign(mockRoomState.state, {
      problemId: "p-two-sum",
      mode,
      interviewerEnabled: ai,
      interviewStartedAt: started ? "2026-01-01T00:00:00Z" : null,
      interviewEndedAt: ended ? "2026-01-01T00:01:00Z" : null,
    });
    if (mode === "interview")
      mockRoomState.state.users = [
        { id: "user-1", displayName: "Alice", role: "interviewer", connected: true },
      ];
    renderPage();
    await user.click(screen.getByTestId("problem-option-group-anagrams"));
    expect(within(await screen.findByRole("dialog")).getByText(text)).toBeVisible();
  });

  it("does not switch when the dialog is cancelled", async () => {
    const user = userEvent.setup();
    joinAsPeer();
    mockRoomState.state.problemId = "p-two-sum";
    renderPage();

    await user.click(screen.getByTestId("problem-option-invert-binary-tree"));
    const dialog = await screen.findByRole("dialog", { name: "Switch to Invert Binary Tree?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockSocket.emit).not.toHaveBeenCalled();
  });
});

describe("R-12: Playwright specs follow the renamed switch button", () => {
  const E2E_DIR = path.resolve(__dirname, "../../../../e2e");

  function e2eFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      if (name === "node_modules") return [];
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return e2eFiles(full);
      return full.endsWith(".ts") ? [full] : [];
    });
  }

  it('clicks "Switch problem", not "Confirm", in the switch dialog', () => {
    const files = e2eFiles(E2E_DIR);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    let switchClicks = 0;
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/name:\s*["']Switch problem["']/.test(line)) switchClicks++;
        if (!line.includes("confirm-dialog")) return;
        for (const next of lines.slice(i + 1, i + 4)) {
          if (/name:\s*["']Confirm["']/.test(next)) {
            offenders.push(`${path.relative(E2E_DIR, file)}:${i + 1}`);
          }
        }
      });
    }
    expect(offenders).toEqual([]);
    expect(switchClicks).toBeGreaterThan(0);
  });
});
