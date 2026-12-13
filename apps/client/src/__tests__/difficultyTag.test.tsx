/// <reference types="node" />

// Acceptance tests for longrun ux-fixes task t24-solver-controls.
// Covers AC-F69: each difficulty has its own color token, clearly different from
// the other 2 and passing the contrast test, and a 3-step bar next to its text.
// Also R-9 (colors come from the index.css tokens) for the difficulty tag.
//
// Client tests run without CSS, so colors are asserted on the text of index.css in
// the style of themeContrast.test.ts, and the tag on the classes and tokens its
// elements use (see SPEC "How each kind of criterion is tested").

import { readFileSync } from "node:fs";
import path from "node:path";
import type { PendingHintRequest, ProblemListItem, PublicProblem } from "@codeshare/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { ProblemPanel } from "../components/ProblemPanel.tsx";
import { ProblemsPage } from "../pages/ProblemsPage.tsx";

type Level = "easy" | "medium" | "hard";
const LEVELS: Level[] = ["easy", "medium", "hard"];

// ---------------------------------------------------------------------------
// Color helpers (index.css), in the style of themeContrast.test.ts
// ---------------------------------------------------------------------------

const CSS = readFileSync(path.resolve(__dirname, "../index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

function themeToken(name: string): string {
  const match = CSS.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!match) throw new Error(`Missing theme token: ${name}`);
  return match[1].trim();
}

function resolveToken(value: string, depth = 0): string {
  const ref = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
  if (!ref || depth > 5) return value;
  return resolveToken(themeToken(ref[1]), depth + 1);
}

type Rgba = { r: number; g: number; b: number; a: number };

function parseColor(raw: string): Rgba {
  const value = resolveToken(raw.trim()).toLowerCase();
  const hex = value.match(/^#([0-9a-f]{6})$/);
  if (hex) {
    return {
      r: Number.parseInt(hex[1].slice(0, 2), 16),
      g: Number.parseInt(hex[1].slice(2, 4), 16),
      b: Number.parseInt(hex[1].slice(4, 6), 16),
      a: 1,
    };
  }
  const rgb = value.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|0?\.\d+|1(?:\.0+)?)\s*)?\)$/,
  );
  if (rgb) {
    return {
      r: Number(rgb[1]),
      g: Number(rgb[2]),
      b: Number(rgb[3]),
      a: rgb[4] === undefined ? 1 : Number(rgb[4]),
    };
  }
  throw new Error(`Unsupported color for the contrast test: ${raw}`);
}

function composite(fg: Rgba, bg: Rgba) {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

function luminance(c: { r: number; g: number; b: number }): number {
  const channel = (v: number) => {
    const n = v / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

function contrast(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Hue in degrees and chroma (max - min channel, 0 to 255). */
function hueAndChroma(c: { r: number; g: number; b: number }) {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const chroma = max - min;
  if (chroma === 0) return { hue: 0, chroma };
  let hue: number;
  if (max === c.r) hue = ((c.g - c.b) / chroma) % 6;
  else if (max === c.g) hue = (c.b - c.r) / chroma + 2;
  else hue = (c.r - c.g) / chroma + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return { hue, chroma };
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

const background = parseColor(themeToken("--color-bg-primary"));

function difficultyColor(level: Level) {
  return composite(parseColor(themeToken(`--color-difficulty-${level}`)), background);
}

// ---------------------------------------------------------------------------
// DOM helpers for the tag and its bar
// ---------------------------------------------------------------------------

function classesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

/** The 3-step bar next to the difficulty text: 3 empty steps in 1 element. */
function findBar(text: HTMLElement): HTMLElement {
  const container = text.parentElement;
  if (!container) throw new Error("The difficulty text has no parent");
  const candidates = Array.from(container.querySelectorAll<HTMLElement>("*")).filter(
    (el) =>
      el !== text &&
      !el.contains(text) &&
      el.children.length === 3 &&
      (el.textContent ?? "").trim() === "",
  );
  expect(candidates, "expected 1 three-step bar next to the difficulty text").toHaveLength(1);
  return candidates[0];
}

/** The tag: the bar and the text, from their nearest common parent. */
function tagOf(text: HTMLElement, bar: HTMLElement): HTMLElement {
  let node: HTMLElement | null = text;
  while (node && !node.contains(bar)) node = node.parentElement;
  if (!node) throw new Error("The bar and the text share no parent");
  return node;
}

function subtreeMarkup(root: Element): string {
  return [root, ...Array.from(root.querySelectorAll("*"))]
    .map((el) => `${el.getAttribute("class") ?? ""} ${el.getAttribute("style") ?? ""}`)
    .join(" ");
}

function stepSignature(bar: HTMLElement): string {
  return Array.from(bar.children)
    .map((step) => `${classesOf(step).sort().join(" ")}|${step.getAttribute("style") ?? ""}`)
    .join(" / ");
}

const NAMED_COLOR =
  /(?:^|[:-])(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?:\/|$)/;

function expectNoHardCodedColor(root: Element): void {
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const cls of classesOf(element)) {
      expect(cls, `hard-coded color in class "${cls}"`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(cls, `hard-coded color in class "${cls}"`).not.toMatch(/(?:rgba?|hsla?|oklch)\(/);
      if (
        /^(?:[a-z-]+:)*(?:bg|text|border(?:-[lrtbxy])?|ring|outline|from|to|fill|stroke)-/.test(cls)
      ) {
        expect(cls, `hard-coded color in class "${cls}"`).not.toMatch(NAMED_COLOR);
      }
    }
    expect(element.getAttribute("style") ?? "", "hard-coded color in inline style").not.toMatch(
      /#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\(/,
    );
  }
}

/** Checks 1 rendered tag and returns its bar's step signature. */
function checkTag(text: HTMLElement, level: Level): string {
  const bar = findBar(text);
  const tag = tagOf(text, bar);
  const markup = subtreeMarkup(tag);
  expect(markup, `the ${level} tag must use --color-difficulty-${level}`).toContain(
    `--color-difficulty-${level}`,
  );
  for (const other of LEVELS.filter((l) => l !== level)) {
    expect(markup, `the ${level} tag must not use --color-difficulty-${other}`).not.toContain(
      `--color-difficulty-${other}`,
    );
  }
  expectNoHardCodedColor(tag);
  return stepSignature(bar);
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function problemOf(level: Level): PublicProblem {
  return {
    id: `p-${level}`,
    slug: `${level}-problem`,
    title: `A ${level} problem`,
    difficulty: level,
    category: "Arrays & Hashing",
    description: "Given `nums`, return something.",
    constraints: [],
    hasSolution: true,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
}

const LIST: ProblemListItem[] = [
  {
    id: "p-dup",
    slug: "contains-duplicate",
    title: "Contains Duplicate",
    category: "Arrays & Hashing",
    difficulty: "easy",
  },
  {
    id: "p-anagrams",
    slug: "group-anagrams",
    title: "Group Anagrams",
    category: "Arrays & Hashing",
    difficulty: "medium",
  },
  {
    id: "p-median",
    slug: "median-of-two-sorted-arrays",
    title: "Median of Two Sorted Arrays",
    category: "Binary Search",
    difficulty: "hard",
  },
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AC-F69: difficulty color tokens in index.css", () => {
  it.each(
    LEVELS,
  )("gives difficulty-%s its own color, not a shade of gray, at WCAG AA contrast on the primary background", (level) => {
    const color = difficultyColor(level);
    const { chroma } = hueAndChroma(color);
    expect(chroma, `--color-difficulty-${level} has no hue of its own`).toBeGreaterThanOrEqual(24);
    expect(contrast(color, background)).toBeGreaterThanOrEqual(4.5);
  });

  it("gives the 3 difficulties clearly different hues", () => {
    const hues = LEVELS.map((level) => hueAndChroma(difficultyColor(level)).hue);
    for (let i = 0; i < hues.length; i += 1) {
      for (let j = i + 1; j < hues.length; j += 1) {
        expect(
          hueDistance(hues[i], hues[j]),
          `--color-difficulty-${LEVELS[i]} and --color-difficulty-${LEVELS[j]} look alike`,
        ).toBeGreaterThanOrEqual(30);
      }
    }
  });
});

describe("AC-F69: difficulty tag in the Solver problem panel", () => {
  it.each(LEVELS)("shows a 3-step bar next to the %s text, in that difficulty's color", (level) => {
    render(<ProblemPanel problem={problemOf(level)} />);
    checkTag(screen.getByText(level), level);
  });

  it("draws a different bar for each difficulty", () => {
    const signatures = LEVELS.map((level) => {
      render(<ProblemPanel problem={problemOf(level)} />);
      const signature = stepSignature(findBar(screen.getByText(level)));
      cleanup();
      return signature;
    });
    expect(new Set(signatures).size).toBe(3);
  });
});

describe("AC-F69: difficulty tag in the Problems list", () => {
  beforeEach(() => {
    mockFetchProblems.mockReset();
    mockFetchProblems.mockResolvedValue(LIST.map((p) => ({ ...p })));
    mockRoomState.state.mode = "collaboration";
    mockRoomState.state.currentUserId = "user-1";
    mockRoomState.state.users = [
      { id: "user-1", displayName: "Ada", role: "peer", connected: true },
    ];
    mockRoomState.state.problemId = null;
  });

  it("shows a 3-step bar next to each row's difficulty text, in that difficulty's color", async () => {
    render(<ProblemsPage />);
    await screen.findByTestId("problem-option-contains-duplicate");
    const signatures = LIST.map((item) => {
      const row = screen.getByTestId(`problem-option-${item.slug}`);
      const text = within(row).getByText(new RegExp(`^${item.difficulty}$`, "i"));
      return checkTag(text, item.difficulty);
    });
    expect(new Set(signatures).size).toBe(3);
  });
});
