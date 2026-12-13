import type { PublicProblem } from "@codeshare/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderInlineCode } from "../components/InlineCode.tsx";
import {
  ProblemHintStatus,
  type ProblemHintStatusProps,
} from "../components/ProblemHintStatus.tsx";
import { ProblemPanel } from "../components/ProblemPanel.tsx";

// AC-NF5 (longrun live-test-fixes, task f06-inline-code-spaces): in a problem
// description or hint, the `code` element of a code span holds exactly the text
// between its backticks, spaces included.

function codeTexts(root: HTMLElement): (string | null)[] {
  return Array.from(root.querySelectorAll("code")).map((c) => c.textContent);
}

function renderText(text: string, isStreaming = false): HTMLElement {
  return render(<p data-testid="out">{renderInlineCode(text, { isStreaming })}</p>).getByTestId(
    "out",
  );
}

function problem(description: string): PublicProblem {
  return {
    id: "p1",
    slug: "spaces",
    title: "Spaces",
    difficulty: "easy",
    category: "Strings",
    description,
    constraints: [],
    hasSolution: false,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
}

function hintProps(overrides: Partial<ProblemHintStatusProps> = {}): ProblemHintStatusProps {
  return {
    hintsUsed: 1,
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

describe("renderInlineCode keeps the spaces inside a code span (AC-NF5)", () => {
  it("keeps a space on each side of the span text", () => {
    const out = renderText("split on ` a ` here");
    expect(codeTexts(out)).toEqual([" a "]);
    expect(out.textContent).toBe("split on  a  here");
  });

  it("keeps 2 spaces between words and the spaces around them", () => {
    const out = renderText("join with ` a  b ` now");
    expect(codeTexts(out)).toEqual([" a  b "]);
  });

  it("keeps 2 spaces on each side of the span text", () => {
    expect(codeTexts(renderText("`  x  `"))).toEqual(["  x  "]);
  });

  it("keeps the padding spaces of a double backtick span around a backtick", () => {
    expect(codeTexts(renderText("write `` `x` `` as is"))).toEqual([" `x` "]);
  });

  it("keeps the spaces of every span next to unpadded spans", () => {
    const out = renderText("`a` and ` b ` and `c  d`");
    expect(codeTexts(out)).toEqual(["a", " b ", "c  d"]);
  });

  it("keeps the spaces of a finished span while a later span is still streaming", () => {
    const out = renderText("use ` x ` then `y", true);
    expect(codeTexts(out)).toEqual([" x "]);
  });
});

describe("problem descriptions and hints keep code span spaces (AC-NF5)", () => {
  it("keeps the spaces in a code span of a problem description", () => {
    render(<ProblemPanel problem={problem("Split the string on ` ` and on ` a  b `.")} />);
    const panel = screen.getByTestId("problem-panel");
    expect(codeTexts(panel)).toEqual([" ", " a  b "]);
  });

  it("keeps the spaces in a code span of a finished hint", () => {
    render(<ProblemHintStatus {...hintProps({ hintTexts: ["Try ` i + 1 ` and ` a  b `."] })} />);
    const output = screen.getByTestId("hint-output");
    expect(codeTexts(output)).toEqual([" i + 1 ", " a  b "]);
  });

  it("keeps the spaces in a code span of a streaming hint", () => {
    render(
      <ProblemHintStatus
        {...hintProps({ isHintStreaming: true, hintsUsed: 0, streamingHintText: "Use ` j ` next" })}
      />,
    );
    const output = screen.getByTestId("hint-output");
    expect(codeTexts(output)).toEqual([" j "]);
  });
});
