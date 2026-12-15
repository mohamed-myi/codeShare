/// <reference types="node" />

// Acceptance tests for longrun ux-fixes task t19-problem-list.
// Covers AC-F24, AC-F51, AC-F23, AC-F22, AC-F49, AC-F3 and R-9.
//
// The list comes through the real useProblems hook with fetchProblems mocked,
// so the tests hold whether the sorting lives in the hook or in the page.
// Client tests run without CSS, so sizes are asserted on the classes and
// tokens the elements use (see SPEC "How each kind of criterion is tested").

import { readFileSync } from "node:fs";
import path from "node:path";
import type { PendingHintRequest, ProblemListItem } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectDisabledOpacityAfterFade } from "./utils/expectDisabledOpacityAfterFade.ts";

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

const mockSocket = vi.hoisted(() => ({ emit: vi.fn() }));

const mockFetchProblems = vi.hoisted(() => vi.fn());

vi.mock("../hooks/useRoom.ts", () => ({
  useRoom: () => mockRoomState,
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({ socket: mockSocket, connected: true }),
}));

vi.mock("../lib/api.ts", async () => {
  const actual = await vi.importActual<typeof import("../lib/api.ts")>("../lib/api.ts");
  return { ...actual, fetchProblems: mockFetchProblems };
});

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ roomCode: "abc-xyz" }),
  };
});

import { ProblemsPage } from "../pages/ProblemsPage.tsx";

// The 18 categories of the seeded NeetCode problems.
const SEED_CATEGORIES = [
  "Arrays & Hashing",
  "Two Pointers",
  "Sliding Window",
  "Stack",
  "Binary Search",
  "Linked List",
  "Trees",
  "Tries",
  "Heap / Priority Queue",
  "Backtracking",
  "Graphs",
  "Advanced Graphs",
  "1-D Dynamic Programming",
  "2-D Dynamic Programming",
  "Greedy",
  "Intervals",
  "Math & Geometry",
  "Bit Manipulation",
];

function item(
  id: string,
  title: string,
  category: string,
  difficulty: ProblemListItem["difficulty"],
): ProblemListItem {
  const slug = title.toLowerCase().replace(/[^a-z]+/g, "-");
  return { id, slug, title, category, difficulty };
}

// In the order the server sends them: ORDER BY category, title.
// "Algorithms" is the category LeetCode gives an imported problem; "Imported"
// is the server's fallback. Neither is a roadmap category.
const PROBLEMS: ProblemListItem[] = [
  item("p-climb", "Climbing Stairs", "1-D Dynamic Programming", "easy"),
  item("p-odd", "Odd Even Jump", "Algorithms", "hard"),
  item("p-dup", "Contains Duplicate", "Arrays & Hashing", "easy"),
  item("p-anagrams", "Group Anagrams", "Arrays & Hashing", "medium"),
  item("p-two-sum", "Two Sum", "Arrays & Hashing", "easy"),
  item("p-robot", "Robot Room Cleaner", "Imported", "hard"),
  item("p-stock", "Best Time to Buy and Sell Stock", "Sliding Window", "easy"),
  item("p-invert", "Invert Binary Tree", "Trees", "easy"),
  item("p-water", "Container With Most Water", "Two Pointers", "medium"),
  item("p-palindrome", "Valid Palindrome", "Two Pointers", "easy"),
];

const IMPORTED_IDS = new Set(["p-odd", "p-robot"]);

const CANDIDATE_LINE = /The interviewer picks the problem\. You['’]ll move to it automatically\./;

/** Finds the roadmap category order exported from lib/roadmapOrder.ts. */
async function loadRoadmapOrder(): Promise<string[]> {
  // A variable path, so a missing module fails only the tests that need it.
  const modulePath = "../lib/roadmapOrder.ts";
  const mod: Record<string, unknown> = await import(/* @vite-ignore */ modulePath);
  const candidates = Object.values(mod).filter(
    (value): value is string[] =>
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((entry) => typeof entry === "string") &&
      value.includes("Arrays & Hashing"),
  );
  if (candidates.length !== 1) {
    throw new Error(
      `lib/roadmapOrder.ts must export exactly 1 category order array, found ${candidates.length}`,
    );
  }
  return candidates[0];
}

function rowFor(problem: ProblemListItem): HTMLElement {
  return screen.getByTestId(`problem-option-${problem.slug}`);
}

function allRows(): HTMLElement[] {
  return screen.getAllByTestId(/^problem-option-/);
}

/** The number shown in a row: a text node made only of digits. */
function rowNumber(row: HTMLElement): number | null {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const found: number[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const match = node.textContent?.trim().match(/^#?(\d+)\.?$/);
    if (match) found.push(Number(match[1]));
  }
  if (found.length > 1) throw new Error(`Row shows more than 1 number: ${found.join(", ")}`);
  return found[0] ?? null;
}

function categoryHeadings(): HTMLElement[] {
  const names = new Set([...SEED_CATEGORIES, "Imported"]);
  return screen
    .getAllByRole("heading")
    .filter((heading) => names.has((heading.textContent ?? "").trim()));
}

function precedes(a: Node, b: Node): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** The category heading that most recently precedes the row. */
function groupOf(row: HTMLElement, headings: HTMLElement[]): string | null {
  let group: string | null = null;
  for (const heading of headings) {
    if (precedes(heading, row)) group = (heading.textContent ?? "").trim();
  }
  return group;
}

function classesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

const NAMED_COLOR =
  /(?:^|[:-])(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?:\/|$)/;

/** R-9: a class must not carry a hard-coded color. */
function expectNoHardCodedColor(classes: string[]): void {
  for (const cls of classes) {
    expect(cls, `hard-coded color in class "${cls}"`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(cls, `hard-coded color in class "${cls}"`).not.toMatch(/(?:rgba?|hsla?|oklch)\(/);
    if (
      /^(?:[a-z-]+:)*(?:bg|text|border(?:-[lrtbxy])?|ring|outline|from|to|fill|stroke)-/.test(cls)
    ) {
      expect(cls, `hard-coded color in class "${cls}"`).not.toMatch(NAMED_COLOR);
    }
  }
}

const INDEX_CSS = readFileSync(path.resolve(__dirname, "../index.css"), "utf8");

function toPx(value: string): number | null {
  const match = value.trim().match(/^(\d*\.?\d+)(px|rem)$/);
  if (!match) return null;
  return match[2] === "rem" ? Number(match[1]) * 16 : Number(match[1]);
}

function cssToken(name: string): string | null {
  const match = INDEX_CSS.match(
    new RegExp(`${name.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\s*:\\s*([^;]+);`),
  );
  return match ? match[1].trim() : null;
}

// Tailwind's default font-size tokens, which index.css imports.
const TAILWIND_TEXT_PX: Record<string, number> = {
  xs: 12,
  sm: 14,
  base: 16,
  lg: 18,
  xl: 20,
  "2xl": 24,
  "3xl": 30,
  "4xl": 36,
};

/** Resolves the font size a class list sets, through tokens only (R-9). */
function fontSizesPx(classes: string[]): number[] {
  const sizes: number[] = [];
  for (const cls of classes) {
    if (/^text-\[(?:length:)?(?:\d|\.)/.test(cls)) {
      throw new Error(`Font size "${cls}" is hard-coded, not a token (R-9)`);
    }
    const varMatch = cls.match(
      /^text-(?:\[(?:length:)?var\((--[\w-]+)\)\]|\((?:length:)?(--[\w-]+)\))$/,
    );
    if (varMatch) {
      const name = varMatch[1] ?? varMatch[2];
      const px = toPx(cssToken(name) ?? "");
      if (px !== null) sizes.push(px);
      continue;
    }
    const named = cls.match(/^text-([\w-]+)$/);
    if (named) {
      const own = cssToken(`--text-${named[1]}`);
      const px = own !== null ? toPx(own) : (TAILWIND_TEXT_PX[named[1]] ?? null);
      if (px !== null) sizes.push(px);
    }
  }
  return sizes;
}

/** Resolves a Tailwind height-like class (h-12, h-[48px], h-[3rem]) to px. */
function sizePx(cls: string, prefix: "h" | "min-h" | "max-h"): number | null {
  const match = cls.match(new RegExp(`^${prefix}-(?:(\\d+(?:\\.5)?)|\\[([^\\]]+)\\])$`));
  if (!match) return null;
  if (match[1]) return Number(match[1]) * 4;
  return toPx(match[2]);
}

function renderPage() {
  return render(<ProblemsPage />);
}

async function renderLoaded() {
  renderPage();
  await screen.findByTestId(`problem-option-${PROBLEMS[0].slug}`);
}

function joinAs(role: string, mode: "collaboration" | "interview") {
  mockRoomState.state.mode = mode;
  mockRoomState.state.currentUserId = "user-1";
  mockRoomState.state.users = [{ id: "user-1", displayName: "Ada", role, connected: true }];
}

describe("Problems list (t19-problem-list)", () => {
  beforeEach(() => {
    mockFetchProblems.mockReset();
    mockFetchProblems.mockResolvedValue(PROBLEMS.map((p) => ({ ...p })));
    mockRoomState.state.mode = "collaboration";
    mockRoomState.state.users = [];
    mockRoomState.state.currentUserId = null;
    mockRoomState.state.problemId = null;
    mockRoomState.state.executionInProgress = false;
    mockRoomState.state.isHintStreaming = false;
    mockRoomState.state.importStatus = null;
    mockSocket.emit.mockClear();
    mockNavigate.mockClear();
  });

  describe("AC-F24: roadmap order with a heading per category", () => {
    it("keeps the roadmap category order as 1 constant in lib/roadmapOrder.ts, starting with Arrays & Hashing", async () => {
      const order = await loadRoadmapOrder();

      expect(order[0]).toBe("Arrays & Hashing");
      expect(new Set(order).size).toBe(order.length);
      for (const category of SEED_CATEGORIES) {
        expect(order, `roadmap order is missing "${category}"`).toContain(category);
      }
      expect(order).not.toContain("Imported");
    });

    it("lists the problems by roadmap category under a heading per category, starting with Arrays & Hashing", async () => {
      const order = await loadRoadmapOrder();
      joinAs("peer", "collaboration");
      await renderLoaded();

      const headings = categoryHeadings();
      const headingNames = headings.map((h) => (h.textContent ?? "").trim());
      const expectedCategories = order.filter((category) =>
        PROBLEMS.some((p) => p.category === category),
      );

      expect(headingNames).toEqual([...expectedCategories, "Imported"]);
      expect(headingNames[0]).toBe("Arrays & Hashing");

      // Each row sits under its own category's heading, and the groups follow the roadmap order.
      const rows = allRows();
      expect(rows).toHaveLength(PROBLEMS.length);
      for (const problem of PROBLEMS) {
        const expectedGroup = IMPORTED_IDS.has(problem.id) ? "Imported" : problem.category;
        expect(groupOf(rowFor(problem), headings), problem.title).toBe(expectedGroup);
      }
      const rowGroups = rows.map((row) => groupOf(row, headings));
      expect(rowGroups.filter((g, i) => g !== rowGroups[i - 1])).toEqual(headingNames);
    });

    it("puts imported problems last, under an Imported heading", async () => {
      joinAs("peer", "collaboration");
      await renderLoaded();

      const rows = allRows();
      const importedRows = PROBLEMS.filter((p) => IMPORTED_IDS.has(p.id)).map(rowFor);
      const roadmapRows = PROBLEMS.filter((p) => !IMPORTED_IDS.has(p.id)).map(rowFor);

      expect(rows.slice(-importedRows.length)).toEqual(expect.arrayContaining(importedRows));
      const importedHeading = screen.getByRole("heading", { name: "Imported" });
      for (const row of roadmapRows) expect(precedes(row, importedHeading)).toBe(true);
      for (const row of importedRows) expect(precedes(importedHeading, row)).toBe(true);
    });

    it("shows no Imported heading when no problem is imported", async () => {
      mockFetchProblems.mockResolvedValue(PROBLEMS.filter((p) => !IMPORTED_IDS.has(p.id)));
      joinAs("peer", "collaboration");
      await renderLoaded();

      expect(screen.getByRole("heading", { name: "Arrays & Hashing" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Imported" })).toBeNull();
    });
  });

  describe("AC-F51: fixed numbers from the roadmap order", () => {
    it("numbers each problem by its place in the roadmap order and leaves imported problems unnumbered", async () => {
      const order = await loadRoadmapOrder();
      joinAs("peer", "collaboration");
      await renderLoaded();

      // Arrays & Hashing comes first and Two Pointers second in the roadmap.
      expect(rowNumber(rowFor(PROBLEMS[2]))).toBe(1); // Contains Duplicate
      expect(rowNumber(rowFor(PROBLEMS[3]))).toBe(2); // Group Anagrams
      expect(rowNumber(rowFor(PROBLEMS[4]))).toBe(3); // Two Sum

      const roadmapSorted = PROBLEMS.filter((p) => !IMPORTED_IDS.has(p.id)).sort(
        (a, b) => order.indexOf(a.category) - order.indexOf(b.category),
      );
      roadmapSorted.forEach((problem, index) => {
        expect(rowNumber(rowFor(problem)), problem.title).toBe(index + 1);
      });

      for (const problem of PROBLEMS.filter((p) => IMPORTED_IDS.has(p.id))) {
        expect(rowNumber(rowFor(problem)), problem.title).toBeNull();
      }
    });

    it("keeps each problem's number when the list is searched", async () => {
      const user = userEvent.setup();
      joinAs("peer", "collaboration");
      await renderLoaded();

      const twoSum = PROBLEMS[4];
      await user.type(screen.getByRole("textbox", { name: "Search problems" }), "Two Sum");
      await waitFor(() => expect(allRows()).toHaveLength(1), { timeout: 2000 });

      expect(rowNumber(rowFor(twoSum))).toBe(3);
    });

    it("keeps each problem's number when the list is filtered by difficulty", async () => {
      const user = userEvent.setup();
      joinAs("peer", "collaboration");
      await renderLoaded();

      await user.click(screen.getByRole("combobox", { name: "Difficulty" }));
      await user.click(screen.getByRole("option", { name: "Medium" }));
      await waitFor(() => expect(allRows()).toHaveLength(2));

      expect(rowNumber(rowFor(PROBLEMS[3]))).toBe(2); // Group Anagrams
      expect(rowNumber(rowFor(PROBLEMS[8]))).toBe(4); // Container With Most Water
    });

    it("applies a search still in its debounce as soon as a filter changes (AC-L12)", async () => {
      const user = userEvent.setup();
      joinAs("peer", "collaboration");
      await renderLoaded();

      await user.type(screen.getByRole("textbox", { name: "Search problems" }), "Anagrams");
      await user.click(screen.getByRole("combobox", { name: "Difficulty" }));
      await user.click(screen.getByRole("option", { name: "Medium" }));

      // No waitFor: the list and count already show both the search and the filter.
      expect(allRows()).toEqual([rowFor(PROBLEMS[3])]);
      expect(screen.getByTestId("problem-count")).toHaveTextContent(`1 of ${PROBLEMS.length}`);
    });

    it("keeps imported problems unnumbered when the list is searched", async () => {
      const user = userEvent.setup();
      joinAs("peer", "collaboration");
      await renderLoaded();

      await user.type(screen.getByRole("textbox", { name: "Search problems" }), "Robot");
      await waitFor(() => expect(allRows()).toHaveLength(1), { timeout: 2000 });

      expect(rowNumber(rowFor(PROBLEMS[5]))).toBeNull();
      expect(screen.getByRole("heading", { name: "Imported" })).toBeInTheDocument();
    });

    it("finds a problem by its number, and never an unnumbered imported one (AC-L10)", async () => {
      const user = userEvent.setup();
      joinAs("peer", "collaboration");
      await renderLoaded();

      const anagrams = PROBLEMS[3];
      const shown = rowNumber(rowFor(anagrams));
      expect(shown).not.toBeNull();
      await user.type(screen.getByRole("textbox", { name: "Search problems" }), String(shown));
      await waitFor(() => expect(allRows()).toEqual([rowFor(anagrams)]), { timeout: 2000 });
      expect(screen.queryByRole("heading", { name: "Imported" })).toBeNull();
    });
  });

  describe("AC-F23: single-line rows with columns", () => {
    it("renders each row 44 to 52px tall with title, category and difficulty in separate single-line columns", async () => {
      joinAs("peer", "collaboration");
      await renderLoaded();

      for (const problem of PROBLEMS) {
        const row = rowFor(problem);
        const classes = classesOf(row);

        const heights = classes
          .map((cls) => sizePx(cls, "h"))
          .filter((px): px is number => px !== null);
        const minHeights = classes
          .map((cls) => sizePx(cls, "min-h"))
          .filter((px): px is number => px !== null);
        const bigPadding = classes.some((cls) => /^py-(?:([4-9]|\d{2,})|\[)/.test(cls));
        const fixedHeight = heights.some((px) => px >= 44 && px <= 52);
        const minHeight = minHeights.some((px) => px >= 44 && px <= 52) && !bigPadding;
        expect(fixedHeight || minHeight, `row height classes: ${classes.join(" ")}`).toBe(true);

        // Columns: the title, category and difficulty sit in different cells of the row.
        const container = row.querySelector(":scope > .grid, :scope > .flex") ?? row;
        expect(classesOf(container).some((cls) => cls === "grid" || cls === "flex")).toBe(true);
        const cellOf = (el: HTMLElement): Element | null => {
          let node: Element | null = el;
          while (node && node.parentElement !== container) node = node.parentElement;
          return node;
        };
        const title = within(row).getByText(problem.title);
        const category = within(row).getByText(problem.category);
        const difficulty = within(row).getByText(new RegExp(`^${problem.difficulty}$`, "i"));
        const cells = [cellOf(title), cellOf(category), cellOf(difficulty)];
        expect(cells.every(Boolean)).toBe(true);
        expect(new Set(cells).size).toBe(3);

        // Single line: the title truncates instead of wrapping.
        let truncates = false;
        for (
          let node: Element | null = title;
          node && node !== row.parentElement;
          node = node.parentElement
        ) {
          if (classesOf(node).some((cls) => cls === "truncate" || cls === "whitespace-nowrap")) {
            truncates = true;
            break;
          }
        }
        expect(truncates, `${problem.title} title must stay on 1 line`).toBe(true);
      }
    });
  });

  describe("AC-F22: Current marker", () => {
    it("marks the current problem's row with a Current tag and a left border", async () => {
      mockRoomState.state.problemId = "p-two-sum";
      joinAs("peer", "collaboration");
      await renderLoaded();

      const current = rowFor(PROBLEMS[4]);
      const other = rowFor(PROBLEMS[2]);

      const tag = within(current).getByText("Current");
      expect(within(other).queryByText("Current")).toBeNull();
      expect(screen.getAllByText("Current")).toHaveLength(1);

      const currentClasses = classesOf(current);
      expect(
        currentClasses.some((cls) => /^border-l(?:-(?:\d+|\[\d+px\]))?$/.test(cls)),
        `current row classes: ${currentClasses.join(" ")}`,
      ).toBe(true);
      const borderClasses = (el: Element) =>
        classesOf(el)
          .filter((cls) => /^border/.test(cls))
          .sort()
          .join(" ");
      expect(borderClasses(current)).not.toBe(borderClasses(other));

      // R-9: the border and the tag use color tokens.
      expectNoHardCodedColor(currentClasses.filter((cls) => /border/.test(cls)));
      for (let node: Element | null = tag; node && node !== current; node = node.parentElement) {
        expectNoHardCodedColor(classesOf(node));
      }
    });

    it("shows no Current tag when no problem is loaded", async () => {
      joinAs("peer", "collaboration");
      await renderLoaded();

      expect(screen.queryByText("Current")).toBeNull();
      // The list still renders its category headings.
      expect(screen.getByRole("heading", { name: "Arrays & Hashing" })).toBeInTheDocument();
    });
  });

  describe("AC-F49: page heading", () => {
    it('shows the heading "Problems" at 20 to 24px next to the problem count', async () => {
      joinAs("peer", "collaboration");
      await renderLoaded();

      const heading = screen.getByRole("heading", { level: 1, name: /^Problems\b/ });
      expect(screen.queryByRole("heading", { level: 1, name: "CodeShare" })).toBeNull();

      const sizes = fontSizesPx(classesOf(heading));
      expect(sizes.length, `heading classes: ${classesOf(heading).join(" ")}`).toBeGreaterThan(0);
      for (const px of sizes) {
        expect(px).toBeGreaterThanOrEqual(20);
        expect(px).toBeLessThanOrEqual(24);
      }
      expectNoHardCodedColor(classesOf(heading));

      const wrapper = heading.parentElement;
      expect(wrapper).not.toBeNull();
      // The count is a text node beside the heading, under the same parent.
      const countPattern = new RegExp(`(?:^|\\D)${PROBLEMS.length}(?:\\D|$)`);
      const texts: string[] = [];
      if (wrapper) {
        const walker = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!heading.contains(node)) texts.push((node.textContent ?? "").trim());
        }
      }
      expect(
        texts.some((text) => countPattern.test(text)),
        `texts beside the heading: ${JSON.stringify(texts)}`,
      ).toBe(true);
    });
  });

  describe("AC-F3: candidate view in Mock Interview", () => {
    it("dims the candidate's disabled rows and explains that the interviewer picks the problem", async () => {
      joinAs("candidate", "interview");
      await renderLoaded();

      expect(screen.getByText(CANDIDATE_LINE)).toBeInTheDocument();

      expectDisabledOpacityAfterFade();
      for (const problem of PROBLEMS) {
        const row = rowFor(problem);
        expect(row).toBeDisabled();
        const classes = classesOf(row);
        expect(
          classes.some((cls) => /^(?:disabled:|aria-disabled:)?opacity-/.test(cls)),
          `${problem.title} row classes: ${classes.join(" ")}`,
        ).toBe(true);
      }
    });

    it("does not select a problem when the candidate clicks a row", async () => {
      const user = userEvent.setup();
      joinAs("candidate", "interview");
      await renderLoaded();

      expect(screen.getByText(CANDIDATE_LINE)).toBeInTheDocument();
      await user.click(rowFor(PROBLEMS[2]));

      expect(mockSocket.emit).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it("does not show the candidate line to the interviewer or in collaboration", async () => {
      joinAs("interviewer", "interview");
      const { unmount } = renderPage();
      await screen.findByRole("heading", { name: "Arrays & Hashing" });
      expect(screen.queryByText(CANDIDATE_LINE)).toBeNull();
      expect(rowFor(PROBLEMS[2])).toBeEnabled();
      unmount();

      joinAs("peer", "collaboration");
      renderPage();
      await screen.findByRole("heading", { name: "Arrays & Hashing" });
      expect(screen.queryByText(CANDIDATE_LINE)).toBeNull();
    });

    it("shows the picked problem's title and Go to Solver once a problem is picked (AC-L15)", async () => {
      const user = userEvent.setup();
      joinAs("candidate", "interview");
      mockRoomState.state.problemId = PROBLEMS[4].id;
      await renderLoaded();

      // The title comes from the list while the problem itself hasn't loaded yet.
      expect(screen.getByText(PROBLEMS[4].title, { selector: "p span" })).toBeInTheDocument();
      expect(screen.getByText(/^The interviewer picked/)).toHaveTextContent(
        `The interviewer picked ${PROBLEMS[4].title}.`,
      );
      expect(screen.queryByText(CANDIDATE_LINE)).toBeNull();
      for (const problem of PROBLEMS) expect(rowFor(problem)).toBeDisabled();

      await user.click(screen.getByRole("button", { name: "Go to Solver" }));
      expect(mockNavigate).toHaveBeenCalledWith("/room/abc-xyz/session/solve");
      expect(mockSocket.emit).not.toHaveBeenCalled();
    });
  });
});
