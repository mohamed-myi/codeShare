// Acceptance tests for longrun live-test-fixes task e05-problems-page.
// Covers AC-L9 (option and button text), AC-L10 (search by title, category and number),
// AC-L12 (filters kept per room for the tab's session) and AC-L15 (the candidate's line
// when a problem is already picked), with R-11 (titles rendered as text).
//
// Sizes and computed opacity (AC-L9 truncation, AC-L33, AC-XE8) are browser checks in
// e2e/tests/94-problems-page.spec.ts (R-17). The fade-up CSS text check is in
// fadeUpOpacityE05.test.ts.

import type { PendingHintRequest, ProblemListItem } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROADMAP_CATEGORY_ORDER } from "../lib/roadmapOrder.ts";

const mockNavigate = vi.hoisted(() => vi.fn());
const mockParams = vi.hoisted(() => ({ roomCode: "abc-xyz" }));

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
    pendingHintRequest: null as PendingHintRequest | null,
    customTestCases: [],
    submissionsUsed: 0,
    submissionLimit: 20,
    executionInProgress: false,
    createdAt: "",
    lastActivityAt: "",
    currentUserId: null as string | null,
    currentProblem: null as Record<string, unknown> | null,
    visibleTestCases: [],
    parameterNames: [],
    lastError: null as string | null,
    executionResult: null,
    importStatus: null as { status: string; message?: string } | null,
    hintTexts: [],
    streamingHintText: "",
    solution: null as string | null,
    isHintStreaming: false,
    isImportEnabled: false,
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
    useParams: () => ({ roomCode: mockParams.roomCode }),
  };
});

import { ProblemsPage } from "../pages/ProblemsPage.tsx";

// ---------------------------------------------------------------------------
// Fixtures: 75 roadmap problems, already in roadmap order, so problem N has number N.
// Titles hold no digits and no category words, so a match comes only from the rule
// under test.

const WORDS = [
  "Amber",
  "Birch",
  "Cedar",
  "Delta",
  "Ember",
  "Fjord",
  "Grove",
  "Harbor",
  "Iris",
  "Juniper",
  "Kestrel",
  "Lagoon",
  "Maple",
  "Nectar",
  "Orchid",
];

function titleFor(n: number): string {
  const a = WORDS[Math.floor((n - 1) / WORDS.length) % WORDS.length] ?? "Amber";
  const b = WORDS[(n - 1) % WORDS.length] ?? "Amber";
  return `${a} ${b} Quest`;
}

const DIFFICULTIES: ProblemListItem["difficulty"][] = ["easy", "medium", "hard"];

function categoryFor(n: number): string {
  // 4 problems per category over the 18 roadmap categories (72), then 3 more in the last.
  const index = Math.min(Math.floor((n - 1) / 4), ROADMAP_CATEGORY_ORDER.length - 1);
  return ROADMAP_CATEGORY_ORDER[index] ?? "Arrays & Hashing";
}

const TOTAL = 75;

const PROBLEMS: ProblemListItem[] = Array.from({ length: TOTAL }, (_, i) => {
  const n = i + 1;
  return {
    id: `p-${n}`,
    slug: `slug-${n}`,
    title: titleFor(n),
    category: categoryFor(n),
    difficulty: DIFFICULTIES[n % 3] ?? "easy",
  };
});

function byNumber(n: number): ProblemListItem {
  const p = PROBLEMS[n - 1];
  if (!p) throw new Error(`No fixture ${n}`);
  return p;
}

const FILTER_KEY_PREFIX = "codeshare:problem-filters:";

// ---------------------------------------------------------------------------
// Helpers

function joinAs(role: "peer" | "interviewer" | "candidate", mode: "collaboration" | "interview") {
  mockRoomState.state.mode = mode;
  mockRoomState.state.currentUserId = "user-1";
  mockRoomState.state.users = [
    { id: "user-1", displayName: "Alice", role, connected: true },
    {
      id: "user-2",
      displayName: "Blair",
      role: role === "candidate" ? "interviewer" : "candidate",
      connected: true,
    },
  ];
}

function rowSlugs(): string[] {
  return screen
    .queryAllByTestId(/^problem-option-/)
    .map((row) => (row.getAttribute("data-testid") ?? "").replace(/^problem-option-/, ""));
}

function searchBox(): HTMLElement {
  return screen.getByRole("textbox", { name: /search problems/i });
}

function categoryCombobox(): HTMLElement {
  return screen.getByRole("combobox", { name: /categor/i });
}

function difficultyCombobox(): HTMLElement {
  return screen.getByRole("combobox", { name: /difficulty/i });
}

function countText(): string {
  return screen.getByTestId("problem-count").textContent ?? "";
}

/** Text of an element without the text of the buttons inside it. */
function textWithoutButtons(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  for (const button of Array.from(clone.querySelectorAll("button"))) button.remove();
  return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
}

/**
 * The innermost element whose text (leaving out any button inside it) equals the given
 * text, so the title may sit in its own element and the button may share the line's parent.
 */
function findByFullText(text: string): HTMLElement | null {
  const all = Array.from(document.body.querySelectorAll<HTMLElement>("*")).filter(
    (el) => el.tagName !== "BUTTON" && textWithoutButtons(el) === text,
  );
  return all[all.length - 1] ?? null;
}

async function search(query: string): Promise<void> {
  const user = userEvent.setup();
  await user.clear(searchBox());
  await user.type(searchBox(), query);
}

function renderPage() {
  return render(<ProblemsPage />);
}

beforeEach(() => {
  window.sessionStorage.clear();
  mockParams.roomCode = "abc-xyz";
  mockProblems.problems = PROBLEMS;
  mockProblems.loading = false;
  mockProblems.error = null;
  mockRoomState.state.roomCode = "abc-xyz";
  mockRoomState.state.mode = "collaboration";
  mockRoomState.state.problemId = null;
  mockRoomState.state.currentProblem = null;
  mockRoomState.state.currentUserId = null;
  mockRoomState.state.users = [];
  mockRoomState.state.executionInProgress = false;
  mockRoomState.state.importStatus = null;
  mockSocket.emit.mockClear();
  mockNavigate.mockClear();
});

// ---------------------------------------------------------------------------

describe("AC-L9: All difficulties", () => {
  it('reads "All difficulties" on the Difficulty button when no difficulty is chosen', () => {
    renderPage();
    expect(difficultyCombobox()).toHaveTextContent(/^All difficulties$/);
  });

  it('keeps "Difficulty" as the control\'s accessible name', () => {
    renderPage();
    const combobox = screen.getByRole("combobox", { name: "Difficulty" });
    expect(combobox).toHaveAccessibleName("Difficulty");
    expect(combobox).toHaveTextContent("All difficulties");
  });

  it('lists "All difficulties" as the default option, with no bare "Difficulty" option', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(difficultyCombobox());
    const listbox = screen.getByRole("listbox");
    const options = within(listbox).getAllByRole("option");
    expect(options[0]).toHaveTextContent(/^All difficulties$/);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(within(listbox).queryByRole("option", { name: /^Difficulty$/ })).toBeNull();
  });

  it('choosing "All difficulties" after a difficulty shows every problem and the default text', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(difficultyCombobox());
    await user.click(screen.getByRole("option", { name: "Hard" }));
    await waitFor(() => expect(rowSlugs().length).toBeLessThan(TOTAL));

    await user.click(difficultyCombobox());
    await user.click(screen.getByRole("option", { name: "All difficulties" }));
    await waitFor(() => expect(rowSlugs()).toHaveLength(TOTAL));
    expect(difficultyCombobox()).toHaveTextContent(/^All difficulties$/);
  });
});

describe("AC-L10: search by title, category and number", () => {
  it('"7" finds number 7 only, not 17, 27 or 70 to 75', async () => {
    renderPage();
    await search("7");
    await waitFor(() => expect(rowSlugs()).toEqual([byNumber(7).slug]));
    expect(countText()).toMatch(new RegExp(`^1 of ${TOTAL}$`));

    // A number past the last problem finds nothing.
    await search("999");
    await waitFor(() => expect(rowSlugs()).toHaveLength(0));
    expect(countText()).toMatch(new RegExp(`^0 of ${TOTAL}$`));
  });

  it("matches a two-digit number exactly", async () => {
    renderPage();
    await search("70");
    await waitFor(() => expect(rowSlugs()).toEqual([byNumber(70).slug]));
  });

  it("trims the query before matching a number", async () => {
    renderPage();
    await search("  12 ");
    await waitFor(() => expect(rowSlugs()).toEqual([byNumber(12).slug]));
  });

  it('"graph" finds every problem in Graphs and Advanced Graphs, case ignored', async () => {
    const expected = PROBLEMS.filter(
      (p) => p.category === "Graphs" || p.category === "Advanced Graphs",
    ).map((p) => p.slug);
    expect(expected).toHaveLength(8);

    renderPage();
    await search("graph");
    await waitFor(() => expect(rowSlugs()).toEqual(expected));
    expect(countText()).toMatch(new RegExp(`^8 of ${TOTAL}$`));

    await search("GRAPH");
    await waitFor(() => expect(rowSlugs()).toEqual(expected));

    // Titles still match, case ignored.
    const kestrel = PROBLEMS.filter((p) => p.title.includes("Kestrel")).map((p) => p.slug);
    expect(kestrel.length).toBeGreaterThan(0);
    await search("kESTREL");
    await waitFor(() => expect(rowSlugs()).toEqual(kestrel));
  });

  it("matches part of a category name", async () => {
    const expected = PROBLEMS.filter((p) => p.category === "Heap / Priority Queue").map(
      (p) => p.slug,
    );
    renderPage();
    await search("priority");
    await waitFor(() => expect(rowSlugs()).toEqual(expected));
  });
});

describe("AC-L12: filters kept per room for the tab's session", () => {
  it("brings back the search and both filters after the page unmounts and mounts again", async () => {
    const user = userEvent.setup();
    const first = renderPage();
    await user.click(categoryCombobox());
    await user.click(screen.getByRole("option", { name: "Graphs" }));
    await user.click(difficultyCombobox());
    await user.click(screen.getByRole("option", { name: "Medium" }));
    await user.type(searchBox(), "quest");
    const expected = PROBLEMS.filter(
      (p) => p.category === "Graphs" && p.difficulty === "medium",
    ).map((p) => p.slug);
    await waitFor(() => expect(rowSlugs()).toEqual(expected));
    first.unmount();

    renderPage();
    // Filtered on the first render, with no wait for the search debounce.
    expect(rowSlugs()).toEqual(expected);
    expect(searchBox()).toHaveValue("quest");
    expect(categoryCombobox()).toHaveTextContent(/^Graphs$/);
    expect(difficultyCombobox()).toHaveTextContent(/^Medium$/);
  });

  it("restores stored filters after a reload, filtered on the first render", () => {
    window.sessionStorage.setItem(
      `${FILTER_KEY_PREFIX}abc-xyz`,
      JSON.stringify({ query: "graph", category: "", difficulty: "" }),
    );
    renderPage();
    const expected = PROBLEMS.filter(
      (p) => p.category === "Graphs" || p.category === "Advanced Graphs",
    ).map((p) => p.slug);
    expect(rowSlugs()).toEqual(expected);
    expect(searchBox()).toHaveValue("graph");
    expect(countText()).toMatch(new RegExp(`^8 of ${TOTAL}$`));
  });

  it("restores a stored category and difficulty after a reload", () => {
    window.sessionStorage.setItem(
      `${FILTER_KEY_PREFIX}abc-xyz`,
      JSON.stringify({ query: "", category: "Trees", difficulty: "hard" }),
    );
    renderPage();
    const expected = PROBLEMS.filter((p) => p.category === "Trees" && p.difficulty === "hard").map(
      (p) => p.slug,
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(rowSlugs()).toEqual(expected);
    expect(categoryCombobox()).toHaveTextContent(/^Trees$/);
    expect(difficultyCombobox()).toHaveTextContent(/^Hard$/);
  });

  it("keeps filters apart per room code", async () => {
    const user = userEvent.setup();
    const first = renderPage();
    await user.click(categoryCombobox());
    await user.click(screen.getByRole("option", { name: "Trees" }));
    await waitFor(() => expect(rowSlugs()).toHaveLength(4));
    first.unmount();

    mockParams.roomCode = "def-ghi";
    mockRoomState.state.roomCode = "def-ghi";
    const second = renderPage();
    expect(rowSlugs()).toHaveLength(TOTAL);
    expect(categoryCombobox()).toHaveTextContent(/^All categories$/);
    second.unmount();

    mockParams.roomCode = "abc-xyz";
    mockRoomState.state.roomCode = "abc-xyz";
    renderPage();
    expect(rowSlugs()).toHaveLength(4);
    expect(categoryCombobox()).toHaveTextContent(/^Trees$/);
  });

  it("stores nothing in localStorage, so the filters last only for the tab's session", async () => {
    const user = userEvent.setup();
    const before = window.localStorage.length;
    renderPage();
    await user.click(categoryCombobox());
    await user.click(screen.getByRole("option", { name: "Trees" }));
    await waitFor(() => expect(rowSlugs()).toHaveLength(4));
    const storedSession = Object.keys(window.sessionStorage).filter((key) =>
      key.startsWith(FILTER_KEY_PREFIX),
    );
    expect(storedSession).toEqual([`${FILTER_KEY_PREFIX}abc-xyz`]);
    const storedLocal = Object.keys(window.localStorage).filter((key) =>
      key.startsWith(FILTER_KEY_PREFIX),
    );
    expect(storedLocal).toEqual([]);
    expect(window.localStorage.length).toBe(before);
  });

  it("brings back an empty search after the user cleared it", async () => {
    window.sessionStorage.setItem(
      `${FILTER_KEY_PREFIX}abc-xyz`,
      JSON.stringify({ query: "graph", category: "", difficulty: "" }),
    );
    const user = userEvent.setup();
    const first = renderPage();
    expect(rowSlugs()).toHaveLength(8);
    await user.clear(searchBox());
    await waitFor(() => expect(rowSlugs()).toHaveLength(TOTAL));
    first.unmount();

    renderPage();
    expect(searchBox()).toHaveValue("");
    expect(rowSlugs()).toHaveLength(TOTAL);
  });

  const INVALID: Array<[string, string]> = [
    ["not JSON", "{not json"],
    ["a string", JSON.stringify("graph")],
    ["an array", JSON.stringify(["graph", "Trees", "hard"])],
    ["null", "null"],
    ["wrong field types", JSON.stringify({ query: 7, category: ["Trees"], difficulty: true })],
    ["an obsolete category", JSON.stringify({ query: "", category: "Expired", difficulty: "" })],
    ["an unknown difficulty", JSON.stringify({ query: "", category: "", difficulty: "extreme" })],
  ];

  it.each(INVALID)("ignores stored data that is %s and starts with empty filters", (_, raw) => {
    window.sessionStorage.setItem(`${FILTER_KEY_PREFIX}abc-xyz`, raw);
    renderPage();
    expect(rowSlugs()).toHaveLength(TOTAL);
    expect(searchBox()).toHaveValue("");
    expect(categoryCombobox()).toHaveTextContent(/^All categories$/);
    expect(difficultyCombobox()).toHaveTextContent(/^All difficulties$/);
  });

  it("does not render a stored query as markup", () => {
    window.sessionStorage.setItem(
      `${FILTER_KEY_PREFIX}abc-xyz`,
      JSON.stringify({ query: "<img src=x>", category: "", difficulty: "" }),
    );
    renderPage();
    expect(searchBox()).toHaveValue("<img src=x>");
    expect(rowSlugs()).toHaveLength(0);
    expect(document.querySelector("[data-testid='problems-page'] img")).toBeNull();
  });
});

describe("AC-L15: the candidate's line when a problem is already picked", () => {
  const CANDIDATE_LINE = "The interviewer picks the problem. You'll move to it automatically.";

  function pick(n: number, title = byNumber(n).title): void {
    const p = byNumber(n);
    mockRoomState.state.problemId = p.id;
    mockRoomState.state.currentProblem = {
      id: p.id,
      slug: p.slug,
      title,
      category: p.category,
      difficulty: p.difficulty,
      description: "",
      constraints: [],
      hasSolution: false,
    };
  }

  it('shows "The interviewer picked <title>." and a Go to Solver button', () => {
    joinAs("candidate", "interview");
    pick(5);
    renderPage();

    expect(findByFullText(`The interviewer picked ${byNumber(5).title}.`)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Go to Solver" })).toBeInTheDocument();
    expect(findByFullText(CANDIDATE_LINE)).toBeNull();
  });

  it("uses the selected id while the previous problem detail is still present", () => {
    joinAs("candidate", "interview");
    pick(5);
    mockRoomState.state.problemId = byNumber(9).id;
    renderPage();
    expect(findByFullText(`The interviewer picked ${byNumber(9).title}.`)).not.toBeNull();
  });

  it("shows the picked line only to the candidate in an interview", () => {
    joinAs("candidate", "interview");
    pick(5);
    const candidateView = renderPage();
    expect(screen.getByRole("button", { name: "Go to Solver" })).toBeInTheDocument();
    candidateView.unmount();

    joinAs("interviewer", "interview");
    const interviewerView = renderPage();
    expect(screen.queryByText(/The interviewer picked/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Go to Solver" })).toBeNull();
    interviewerView.unmount();

    joinAs("peer", "collaboration");
    renderPage();
    expect(screen.queryByText(/The interviewer picked/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Go to Solver" })).toBeNull();
  });

  it("opens the Solver from the Go to Solver button, and the page itself moves nobody", async () => {
    const user = userEvent.setup();
    joinAs("candidate", "interview");
    pick(5);
    renderPage();
    expect(mockNavigate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Go to Solver" }));
    expect(mockNavigate).toHaveBeenCalledWith("/room/abc-xyz/session/solve");
    expect(mockSocket.emit).not.toHaveBeenCalled();
  });

  it("renders the problem title as text, never as markup (R-11)", () => {
    joinAs("candidate", "interview");
    pick(5, '<img src="x" alt="injected">');
    renderPage();

    expect(findByFullText('The interviewer picked <img src="x" alt="injected">.')).not.toBeNull();
    expect(document.querySelector("img[alt='injected']")).toBeNull();
  });

  it("switches from the AC-F3 line to the picked line when the interviewer picks", () => {
    joinAs("candidate", "interview");
    const view = renderPage();
    expect(findByFullText(CANDIDATE_LINE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Go to Solver" })).toBeNull();

    pick(9);
    view.rerender(<ProblemsPage />);
    expect(findByFullText(`The interviewer picked ${byNumber(9).title}.`)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Go to Solver" })).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
