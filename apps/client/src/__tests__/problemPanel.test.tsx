import type { PublicProblem } from "@codeshare/shared";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProblemPanel } from "../components/ProblemPanel.tsx";

const mockProblem: PublicProblem = {
  id: "p1",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description:
    "Given an array of integers `nums` and an integer `target`, return indices of the two numbers such that they add up to `target`.",
  constraints: ["2 <= nums.length <= 10^4", "-10^9 <= nums[i] <= 10^9"],
  hasSolution: true,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
};

const baseHintProps = {
  hintsUsed: 0,
  hintLimit: 2,
  pendingHintRequest: null,
  isHintStreaming: false,
  hintTexts: [],
  streamingHintText: "",
  currentUserId: "user1",
  mode: "collaboration" as const,
  executionInProgress: false,
  onRequestHint: vi.fn(),
  onApproveHint: vi.fn(),
  onDenyHint: vi.fn(),
};

describe("ProblemPanel", () => {
  it("shows empty state when no problem selected", () => {
    render(<ProblemPanel problem={null} />);
    expect(screen.getByText("Select a problem to begin.")).toBeDefined();
  });

  it("displays problem title and difficulty badge", () => {
    render(<ProblemPanel problem={mockProblem} />);
    expect(screen.getByText("Two Sum")).toBeDefined();
    expect(screen.getByText("easy")).toBeDefined();
  });

  it("displays category", () => {
    render(<ProblemPanel problem={mockProblem} />);
    expect(screen.getByText("Arrays & Hashing")).toBeDefined();
  });

  it("renders inline code in description", () => {
    render(<ProblemPanel problem={mockProblem} />);
    const codeElements = document.querySelectorAll("code");
    expect(codeElements.length).toBeGreaterThan(0);
    const codeTexts = [...codeElements].map((el) => el.textContent);
    expect(codeTexts).toContain("nums");
    expect(codeTexts).toContain("target");
  });

  it("lists visible examples in order, with inputs in parameter order followed by other keys", () => {
    const first = {
      id: "one",
      problemId: "p1",
      isVisible: true,
      orderIndex: 0,
      input: { target: 9, nums: [2, 7, 11, 15] },
      expectedOutput: [0, 1],
    };
    render(
      <ProblemPanel
        problem={mockProblem}
        parameterNames={["nums", "target"]}
        visibleTestCases={[
          first,
          {
            ...first,
            id: "two",
            orderIndex: 1,
            input: { extra: "other", nums: [] },
            expectedOutput: null,
          },
          { ...first, id: "hidden", orderIndex: 2, isVisible: false, expectedOutput: "secret" },
        ]}
      />,
    );
    expect(
      screen.getAllByRole("heading", { level: 2, name: /^Example/ }).map((h) => h.textContent),
    ).toEqual(["Example 1", "Example 2"]);
    const input = screen.getByText("Input: nums = [2,7,11,15], target = 9");
    expect(
      input.compareDocumentPosition(screen.getByText("Constraints:")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("Output: [0,1]")).toBeVisible();
    expect(screen.getByText('Input: nums = [], extra = "other"')).toBeVisible();
    expect(screen.getByText("Output: null")).toBeVisible();
    expect(screen.queryByText(/secret/)).toBeNull();
  });

  it("omits examples without visible test cases", () => {
    render(<ProblemPanel problem={mockProblem} visibleTestCases={[]} />);
    expect(screen.queryByRole("heading", { name: /^Example/ })).toBeNull();
  });

  it("displays constraints as a list", () => {
    render(<ProblemPanel problem={mockProblem} />);
    expect(screen.getByText("Constraints:")).toBeDefined();
    expect(screen.getByText("2 <= nums.length <= 10^4")).toBeDefined();
  });

  it("shows attribution for user_submitted problems with sourceUrl", () => {
    const imported: PublicProblem = {
      ...mockProblem,
      source: "user_submitted",
      sourceUrl: "https://leetcode.com/problems/two-sum/",
    };
    render(<ProblemPanel problem={imported} />);
    expect(screen.getByText("LeetCode")).toBeDefined();
  });

  it("does not show attribution for curated problems", () => {
    render(<ProblemPanel problem={mockProblem} />);
    expect(screen.queryByText("LeetCode")).toBeNull();
  });
});

describe("ProblemPanel - Hint integration", () => {
  it("does not show hint button in interview mode", () => {
    render(<ProblemPanel problem={mockProblem} hint={{ ...baseHintProps, mode: "interview" }} />);
    expect(screen.queryByText(/Get Hint/)).toBeNull();
  });

  it("does not show hint button when no hint props", () => {
    render(<ProblemPanel problem={mockProblem} />);
    expect(screen.queryByText(/Get Hint/)).toBeNull();
  });

  it("shows request hint button and calls onRequestHint when available", () => {
    const onRequestHint = vi.fn();
    render(<ProblemPanel problem={mockProblem} hint={{ ...baseHintProps, onRequestHint }} />);

    fireEvent.click(screen.getByTestId("request-hint-button"));
    expect(onRequestHint).toHaveBeenCalledOnce();
  });

  it("does not show hint button when hints exhausted", () => {
    render(
      <ProblemPanel
        problem={mockProblem}
        hint={{ ...baseHintProps, hintsUsed: 2, hintLimit: 2 }}
      />,
    );
    expect(screen.queryByText(/Get Hint/)).toBeNull();
    expect(screen.getByText("All hints used")).toBeDefined();
  });

  it("shows waiting message for requester", () => {
    render(
      <ProblemPanel
        problem={mockProblem}
        hint={{
          ...baseHintProps,
          pendingHintRequest: {
            requestedBy: "user1",
            requestedAt: "2024-01-01T00:00:00.000Z",
            requestId: "request-1",
          },
        }}
      />,
    );
    expect(screen.getByText("Waiting for partner's approval...")).toBeDefined();
  });

  it("shows approve/deny for partner", () => {
    render(
      <ProblemPanel
        problem={mockProblem}
        hint={{
          ...baseHintProps,
          pendingHintRequest: {
            requestedBy: "other-user",
            requestedAt: "2024-01-01T00:00:00.000Z",
            requestId: "request-1",
          },
        }}
      />,
    );
    expect(screen.getByText("Your partner wants a hint.")).toBeDefined();
    expect(screen.getByText("Approve")).toBeDefined();
    expect(screen.getByText("Deny")).toBeDefined();
  });

  it("approve button calls onApproveHint", () => {
    const onApproveHint = vi.fn();
    render(
      <ProblemPanel
        problem={mockProblem}
        hint={{
          ...baseHintProps,
          onApproveHint,
          pendingHintRequest: {
            requestedBy: "other-user",
            requestedAt: "2024-01-01T00:00:00.000Z",
            requestId: "request-1",
          },
        }}
      />,
    );
    fireEvent.click(screen.getByText("Approve"));
    expect(onApproveHint).toHaveBeenCalledOnce();
    expect(onApproveHint).toHaveBeenCalledWith("request-1");
  });

  it("deny button calls onDenyHint", () => {
    const onDenyHint = vi.fn();
    render(
      <ProblemPanel
        problem={mockProblem}
        hint={{
          ...baseHintProps,
          onDenyHint,
          pendingHintRequest: {
            requestedBy: "other-user",
            requestedAt: "2024-01-01T00:00:00.000Z",
            requestId: "request-1",
          },
        }}
      />,
    );
    fireEvent.click(screen.getByText("Deny"));
    expect(onDenyHint).toHaveBeenCalledOnce();
    expect(onDenyHint).toHaveBeenCalledWith("request-1");
  });

  it("shows streaming hint text with cursor", () => {
    render(
      <ProblemPanel
        problem={mockProblem}
        hint={{
          ...baseHintProps,
          isHintStreaming: true,
          streamingHintText: "Consider using",
        }}
      />,
    );
    expect(screen.getByText(/Consider using/)).toBeDefined();
    const cursor = document.querySelector(".animate-pulse");
    expect(cursor).not.toBeNull();
  });

  it("shows completed hint text", () => {
    render(
      <ProblemPanel
        problem={mockProblem}
        hint={{
          ...baseHintProps,
          hintTexts: ["Use a hash map approach"],
          hintsUsed: 1,
          hintLimit: 2,
        }}
      />,
    );
    expect(screen.getByText("Use a hash map approach")).toBeDefined();
  });

  it("blocks hint button while execution is running", () => {
    render(
      <ProblemPanel problem={mockProblem} hint={{ ...baseHintProps, executionInProgress: true }} />,
    );
    expect(screen.queryByText("Get Hint (2 remaining)")).toBeNull();
    expect(screen.getByText(/Finish the current execution/i)).toBeDefined();
  });
});
