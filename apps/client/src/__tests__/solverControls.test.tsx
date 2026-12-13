/// <reference types="node" />

// Acceptance tests for longrun ux-fixes task t24-solver-controls.
// Covers AC-F34 (bottom tab roles and arrow keys), AC-F45 (outline Request Hint,
// Submit as the only filled button), AC-F54 (inline code in hint text), and the
// parts of R-8 and R-9 these controls touch.
//
// Client tests run without CSS, so button styles are asserted on the classes the
// elements use and on the rules those classes have in index.css (see SPEC "How
// each kind of criterion is tested").

import { readFileSync } from "node:fs";
import path from "node:path";
import type { PublicProblem } from "@codeshare/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  ProblemHintStatus,
  type ProblemHintStatusProps,
} from "../components/ProblemHintStatus.tsx";
import { ProblemPanel } from "../components/ProblemPanel.tsx";
import { SolverResultsTabs } from "../components/SolverResultsTabs.tsx";
import { SolverToolbar } from "../components/SolverToolbar.tsx";

const INDEX_CSS = readFileSync(path.resolve(__dirname, "../index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

function classesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

const NAMED_COLOR =
  /(?:^|[:-])(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?:\/|$)/;

/** R-9: no class or inline style in the subtree carries a hard-coded color. */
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
    const style = element.getAttribute("style") ?? "";
    expect(style, "hard-coded color in inline style").not.toMatch(
      /#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\(/,
    );
  }
}

// ---------------------------------------------------------------------------
// CSS helpers for "outline" and "filled" buttons
// ---------------------------------------------------------------------------

function escapeRegExp(value: string): string {
  return value.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
}

/** Declarations of the plain `.name { ... }` rules in index.css. */
function classDeclarations(name: string): Array<{ property: string; value: string }> {
  const pattern = new RegExp(`(?:^|[},])\\s*\\.${escapeRegExp(name)}\\s*\\{([^}]*)\\}`, "g");
  const result: Array<{ property: string; value: string }> = [];
  for (const match of INDEX_CSS.matchAll(pattern)) {
    for (const chunk of match[1].split(";")) {
      const colon = chunk.indexOf(":");
      if (colon === -1) continue;
      result.push({
        property: chunk.slice(0, colon).trim().toLowerCase(),
        value: chunk
          .slice(colon + 1)
          .replace(/!important/i, "")
          .trim(),
      });
    }
  }
  return result;
}

function resolveVars(value: string, depth = 0): string {
  if (depth > 5) return value;
  return value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)/g, (_w, name: string, fb) => {
    const match = INDEX_CSS.match(new RegExp(`${escapeRegExp(name)}\\s*:\\s*([^;]+);`));
    if (match) return resolveVars(match[1].trim(), depth + 1);
    return fb ? resolveVars(String(fb).trim(), depth + 1) : "";
  });
}

/** Alpha of a color, 0 for transparent/none, null when it isn't a color. */
function alphaOf(raw: string): number | null {
  const value = resolveVars(raw).trim().toLowerCase();
  if (value === "" || value === "transparent" || value === "none") return 0;
  const hex = value.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    const d = hex[1];
    if (d.length === 8) return Number.parseInt(d.slice(6), 16) / 255;
    if (d.length === 4) return Number.parseInt(d[3] + d[3], 16) / 255;
    return 1;
  }
  if (/^(white|black|currentcolor)$/.test(value)) return 1;
  const fn = value.match(/^(?:rgba?|hsla?|oklch|oklab|lab|lch)\((.*)\)$/);
  if (!fn) return null;
  const args = fn[1];
  let alpha: string | undefined;
  if (args.includes("/")) alpha = args.split("/")[1]?.trim();
  else {
    const parts = args.split(",").map((p) => p.trim());
    alpha = parts.length === 4 ? parts[3] : undefined;
  }
  if (alpha === undefined) return 1;
  return alpha.endsWith("%") ? Number.parseFloat(alpha) / 100 : Number.parseFloat(alpha);
}

/** A solid background: a color at 20% opacity or more. */
function isSolidBackground(value: string): boolean {
  const first =
    resolveVars(value)
      .trim()
      .split(/\s+(?![^(]*\))/)[0] ?? "";
  const alpha = alphaOf(first);
  return alpha !== null && alpha >= 0.2;
}

/** Unprefixed Tailwind background-color class, such as bg-white or bg-[var(--x)]. */
function tailwindBackground(cls: string): string | null {
  const arbitrary = cls.match(/^bg-\[(?:color:)?(.+)\]$/);
  if (arbitrary) return arbitrary[1].replace(/_/g, " ");
  const shorthand = cls.match(/^bg-\((?:color:)?(--[\w-]+)\)$/);
  if (shorthand) return `var(${shorthand[1]})`;
  if (cls === "bg-transparent" || cls === "bg-none") return "transparent";
  const token = cls.match(/^bg-([\w-]+?)(?:\/(\d+))?$/);
  if (token) {
    if (INDEX_CSS.includes(`--color-${token[1]}:`)) {
      return token[2] ? "rgba(0,0,0,0.5)" : `var(--color-${token[1]})`;
    }
    // A Tailwind palette color (bg-white, bg-zinc-100...) is filled.
    return "#ffffff";
  }
  return null;
}

/** Whether the button is drawn as a filled button. */
function isFilled(button: Element): boolean {
  for (const cls of classesOf(button)) {
    if (cls === "ui-flat-button") return true;
    const tw = tailwindBackground(cls);
    if (tw !== null && isSolidBackground(tw)) return true;
    for (const decl of classDeclarations(cls)) {
      if (
        (decl.property === "background" || decl.property === "background-color") &&
        isSolidBackground(decl.value)
      ) {
        return true;
      }
    }
  }
  return false;
}

function borderIsVisible(value: string): boolean {
  const resolved = resolveVars(value).trim().toLowerCase();
  if (/^(none|0|0px|hidden)$/.test(resolved)) return false;
  if (/\b(none|hidden)\b/.test(resolved) && !/\b(solid|dashed|dotted|double)\b/.test(resolved)) {
    return false;
  }
  return true;
}

/** Whether the button has a visible border, from a Tailwind class or an index.css rule. */
function hasBorder(button: Element): boolean {
  for (const cls of classesOf(button)) {
    if (/^border(?:-[1-8])?$/.test(cls) || /^border-\[(?:length:)?\d/.test(cls)) return true;
    for (const decl of classDeclarations(cls)) {
      if (decl.property === "border" && borderIsVisible(decl.value)) return true;
      if (decl.property === "border-width" && borderIsVisible(decl.value)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const problem: PublicProblem = {
  id: "p1",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description:
    "Given an array of integers `nums` and an integer `target`, return the indices of the two numbers.",
  constraints: ["2 <= nums.length <= 10^4"],
  hasSolution: true,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
};

function hintProps(overrides: Partial<ProblemHintStatusProps> = {}): ProblemHintStatusProps {
  return {
    hintsUsed: 0,
    hintLimit: 2,
    pendingHintRequest: null,
    isHintStreaming: false,
    executionInProgress: false,
    hintTexts: [],
    streamingHintText: "",
    currentUserId: "user-1",
    mode: "collaboration",
    onRequestHint: vi.fn(),
    onApproveHint: vi.fn(),
    onDenyHint: vi.fn(),
    ...overrides,
  };
}

function renderToolbar() {
  return render(
    <SolverToolbar
      onRun={vi.fn()}
      onSubmit={vi.fn()}
      onRequestReveal={vi.fn()}
      onOpenImport={vi.fn()}
      onToggleProblemPanel={vi.fn()}
      onToggleResultsPanel={vi.fn()}
      actionsDisabled={false}
      executionDisabled={false}
      importDisabled={false}
      solutionAvailable={true}
      connected={true}
      canImport={true}
      canRevealSolution={true}
      problemCollapsed={false}
      resultsCollapsed={false}
    />,
  );
}

type ResultsTab = "testcases" | "results" | "interviewer";

function TabsHarness({
  initial = "testcases",
  showInterviewerTab = true,
  onTabChange,
}: {
  initial?: ResultsTab;
  showInterviewerTab?: boolean;
  onTabChange?: (tab: ResultsTab) => void;
}) {
  const [tab, setTab] = useState<ResultsTab>(initial);
  return (
    <SolverResultsTabs
      activeTab={tab}
      showInterviewerTab={showInterviewerTab}
      interviewerUnread={2}
      onTabChange={(next) => {
        onTabChange?.(next);
        setTab(next);
      }}
    />
  );
}

const TEST_CASES = /^Test Cases/;
const RESULTS = /^Results/;
const AI = /^AI interviewer/;

// ---------------------------------------------------------------------------
// AC-F34
// ---------------------------------------------------------------------------

describe("AC-F34: Solver bottom tabs", () => {
  it("renders the bottom tabs as a tablist of tabs in order", () => {
    render(<TabsHarness />);
    const tablist = screen.getByRole("tablist");
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveAccessibleName(TEST_CASES);
    expect(tabs[1]).toHaveAccessibleName(RESULTS);
    expect(tabs[2]).toHaveAccessibleName(AI);
  });

  it("marks only the active tab with aria-selected", () => {
    render(<TabsHarness initial="results" />);
    expect(screen.getByRole("tab", { name: RESULTS })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: TEST_CASES })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: AI })).toHaveAttribute("aria-selected", "false");
  });

  it("moves aria-selected when a tab is clicked", async () => {
    const onTabChange = vi.fn();
    render(<TabsHarness onTabChange={onTabChange} />);
    await userEvent.setup().click(screen.getByRole("tab", { name: AI }));
    expect(onTabChange).toHaveBeenLastCalledWith("interviewer");
    expect(screen.getByRole("tab", { name: AI })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: TEST_CASES })).toHaveAttribute("aria-selected", "false");
  });

  it("keeps only the selected tab in the Tab order", async () => {
    render(<TabsHarness />);
    expect(screen.getByRole("tab", { name: TEST_CASES }).tabIndex).toBe(0);
    expect(screen.getByRole("tab", { name: RESULTS }).tabIndex).toBe(-1);
    expect(screen.getByRole("tab", { name: AI }).tabIndex).toBe(-1);
    await userEvent.setup().click(screen.getByRole("tab", { name: RESULTS }));
    expect(screen.getByRole("tab", { name: TEST_CASES }).tabIndex).toBe(-1);
    expect(screen.getByRole("tab", { name: RESULTS }).tabIndex).toBe(0);
  });

  it("ArrowRight and ArrowLeft move focus and selection to the next and previous tab", async () => {
    const onTabChange = vi.fn();
    render(<TabsHarness onTabChange={onTabChange} />);
    const user = userEvent.setup();
    screen.getByRole("tab", { name: TEST_CASES }).focus();

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: RESULTS })).toHaveFocus();
    expect(screen.getByRole("tab", { name: RESULTS })).toHaveAttribute("aria-selected", "true");
    expect(onTabChange).toHaveBeenLastCalledWith("results");

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: AI })).toHaveFocus();
    expect(onTabChange).toHaveBeenLastCalledWith("interviewer");

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: RESULTS })).toHaveFocus();
    expect(screen.getByRole("tab", { name: RESULTS })).toHaveAttribute("aria-selected", "true");
    expect(onTabChange).toHaveBeenLastCalledWith("results");
  });

  it("wraps around at both ends", async () => {
    const onTabChange = vi.fn();
    render(<TabsHarness onTabChange={onTabChange} />);
    const user = userEvent.setup();
    screen.getByRole("tab", { name: TEST_CASES }).focus();

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: AI })).toHaveFocus();
    expect(onTabChange).toHaveBeenLastCalledWith("interviewer");

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: TEST_CASES })).toHaveFocus();
    expect(onTabChange).toHaveBeenLastCalledWith("testcases");
  });

  it("moves only between the tabs shown when the AI chat has its own column", async () => {
    const onTabChange = vi.fn();
    render(<TabsHarness initial="results" showInterviewerTab={false} onTabChange={onTabChange} />);
    const user = userEvent.setup();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    screen.getByRole("tab", { name: RESULTS }).focus();

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: TEST_CASES })).toHaveFocus();
    expect(onTabChange).toHaveBeenLastCalledWith("testcases");
    expect(onTabChange).not.toHaveBeenCalledWith("interviewer");
  });

  it("ignores other keys", async () => {
    const onTabChange = vi.fn();
    render(<TabsHarness onTabChange={onTabChange} />);
    const user = userEvent.setup();
    const first = screen.getByRole("tab", { name: TEST_CASES });
    first.focus();
    await user.keyboard("x");
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(onTabChange).not.toHaveBeenCalled();
  });

  it("R-9: the tabs use no hard-coded colors", () => {
    render(<TabsHarness initial="results" />);
    expectNoHardCodedColor(screen.getByRole("tablist"));
  });
});

// ---------------------------------------------------------------------------
// AC-F45
// ---------------------------------------------------------------------------

describe("AC-F45: outline Request Hint, Submit as the only filled button", () => {
  it("draws Request Hint as an outline button: a visible border and no solid fill", () => {
    render(<ProblemHintStatus {...hintProps()} />);
    const button = screen.getByRole("button", { name: "Request Hint" });
    expect(classesOf(button)).not.toContain("ui-flat-button");
    expect(isFilled(button), "Request Hint must not be a filled button").toBe(false);
    expect(hasBorder(button), "Request Hint must have a visible border").toBe(true);
  });

  it("keeps Request Hint an outline button while it is disabled", () => {
    render(<ProblemHintStatus {...hintProps({ executionInProgress: true })} />);
    const button = screen.getByRole("button", { name: "Request Hint" });
    expect(button).toBeDisabled();
    expect(isFilled(button)).toBe(false);
    expect(hasBorder(button)).toBe(true);
  });

  it("makes Submit the only filled button among the Solver controls", () => {
    renderToolbar();
    render(<ProblemPanel problem={problem} hint={hintProps()} />);
    const filled = screen.getAllByRole("button").filter(isFilled);
    expect(filled.map((b) => b.getAttribute("data-testid") ?? b.textContent)).toEqual([
      "submit-code-button",
    ]);
  });

  it("R-9: draws the outline Request Hint with token colors only", () => {
    render(<ProblemHintStatus {...hintProps()} />);
    const button = screen.getByRole("button", { name: "Request Hint" });
    expect(hasBorder(button), "Request Hint must have a visible border").toBe(true);
    expectNoHardCodedColor(button);
    for (const cls of classesOf(button)) {
      if (cls === "ui-flat-button") continue;
      for (const decl of classDeclarations(cls)) {
        expect(decl.value, `.${cls} sets ${decl.property} to a hard-coded color`).not.toMatch(
          /#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\(/,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------
// AC-F54
// ---------------------------------------------------------------------------

function descriptionCode(text: string): HTMLElement {
  const code = Array.from(document.querySelectorAll("code")).find(
    (el) => el.textContent === text && !el.closest('[data-testid="hint-output"]'),
  );
  if (!code) throw new Error(`No description <code> with text "${text}"`);
  return code;
}

function hintOutput(): HTMLElement {
  return screen.getByTestId("hint-output");
}

describe("AC-F54: inline code in hint text", () => {
  it("renders backticked spans of a finished hint as code, with no raw backticks", () => {
    render(
      <ProblemPanel
        problem={problem}
        hint={hintProps({ hintsUsed: 1, hintTexts: ["Store each `num` in a `dict` as you go."] })}
      />,
    );
    const output = hintOutput();
    expect(output.textContent).not.toContain("`");
    expect(output.textContent).toContain("Store each num in a dict as you go.");
    const codes = Array.from(output.querySelectorAll("code")).map((c) => c.textContent);
    expect(codes).toEqual(["num", "dict"]);
  });

  it("styles hint code the same way as code in the problem description", () => {
    render(
      <ProblemPanel
        problem={problem}
        hint={hintProps({ hintsUsed: 1, hintTexts: ["Compare against `target - x`."] })}
      />,
    );
    const hintCode = hintOutput().querySelector("code");
    expect(hintCode).not.toBeNull();
    expect(hintCode?.textContent).toBe("target - x");
    expect(classesOf(hintCode as Element).sort()).toEqual(
      classesOf(descriptionCode("nums")).sort(),
    );
  });

  it("renders inline code while the hint is still streaming", () => {
    render(
      <ProblemPanel
        problem={problem}
        hint={hintProps({ isHintStreaming: true, streamingHintText: "Try a `set` to " })}
      />,
    );
    const output = hintOutput();
    expect(output.textContent).not.toContain("`");
    const code = output.querySelector("code");
    expect(code?.textContent).toBe("set");
    expect(classesOf(code as Element).sort()).toEqual(classesOf(descriptionCode("nums")).sort());
  });

  it("renders code at the start and end of the hint and keeps plain hints unchanged", () => {
    const { rerender } = render(
      <ProblemPanel
        problem={problem}
        hint={hintProps({ hintsUsed: 1, hintTexts: ["`a` or `b`"] })}
      />,
    );
    expect(hintOutput().textContent).toBe("a or b");
    expect(Array.from(hintOutput().querySelectorAll("code")).map((c) => c.textContent)).toEqual([
      "a",
      "b",
    ]);

    rerender(
      <ProblemPanel
        problem={problem}
        hint={hintProps({ hintsUsed: 1, hintTexts: ["Think about what you have seen."] })}
      />,
    );
    expect(hintOutput().textContent).toBe("Think about what you have seen.");
    expect(hintOutput().querySelector("code")).toBeNull();
  });

  it("renders hint text as text, never as HTML", () => {
    render(
      <ProblemPanel
        problem={problem}
        hint={hintProps({
          hintsUsed: 1,
          hintTexts: ['Use `<b>bold</b>` and <img src="x" onerror="alert(1)"> here.'],
        })}
      />,
    );
    const output = hintOutput();
    expect(output.querySelector("b")).toBeNull();
    expect(output.querySelector("img")).toBeNull();
    expect(output.querySelector("code")?.textContent).toBe("<b>bold</b>");
    expect(output.textContent).toContain('<img src="x" onerror="alert(1)">');
  });

  // AC-M9c changes this: the Solver page announces a live hint once, so the list itself isn't
  // a live region and a hint from room state isn't read.
  it("R-8: keeps a finished hint outside any live region of the panel", () => {
    const { rerender } = render(<ProblemPanel problem={problem} hint={hintProps()} />);
    rerender(
      <ProblemPanel
        problem={problem}
        hint={hintProps({ hintsUsed: 1, hintTexts: ["Use a `dict`."] })}
      />,
    );
    const region = hintOutput().closest('[aria-live], [role="status"], [role="log"]');
    expect(region, "the hint is inside a live region").toBeNull();
  });
});
