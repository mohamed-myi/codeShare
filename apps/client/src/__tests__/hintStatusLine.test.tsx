import type { PendingHintRequest, PublicProblem } from "@codeshare/shared";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ProblemHintStatus,
  type ProblemHintStatusProps,
} from "../components/ProblemHintStatus.tsx";
import { ProblemPanel } from "../components/ProblemPanel.tsx";

// AC-L39a (longrun live-test-fixes, task c06-hint-status-line): in a Collaboration
// room the hint area keeps 1 status line in the page before, during and after a run
// and in every hint state. Only its text changes. R-8: its dynamic text is announced.

const FINISH_TEXT = "Finish the current execution before requesting a hint.";
const ALL_USED_TEXT = "All hints used";
const WAITING_TEXT = /Waiting for partner/i;

const OWN_REQUEST: PendingHintRequest = {
  requestedBy: "user-1",
  requestedAt: "2026-01-01T00:00:00.000Z",
  requestId: "req-own",
};

const PARTNER_REQUEST: PendingHintRequest = {
  requestedBy: "user-2",
  requestedAt: "2026-01-01T00:00:00.000Z",
  requestId: "req-partner",
};

const problem: PublicProblem = {
  id: "p1",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Given an array of integers `nums` and an integer `target`, return indices.",
  constraints: ["2 <= nums.length <= 10^4"],
  hasSolution: true,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
};

function props(overrides: Partial<ProblemHintStatusProps> = {}): ProblemHintStatusProps {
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

function statusLine(): HTMLElement {
  return screen.getByTestId("hint-status-line");
}

function lineText(): string {
  return (statusLine().textContent ?? "").trim();
}

describe("AC-L39a: 1 hint status line that stays in the page", () => {
  it("counts down from the server deadline outside the live region for both roles", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<ProblemHintStatus {...props()} />);
      const status = screen.getByRole("status");
      const hintDeadline = Date.now() + 2100;
      rerender(<ProblemHintStatus {...props({ pendingHintRequest: OWN_REQUEST, hintDeadline })} />);
      expect(status).toHaveTextContent(/^Waiting for partner's approval\.$/);
      expect(lineText()).toBe("Waiting for partner's approval. 3 s left.");
      expect(screen.getByText("3 s left.").closest('[aria-live], [role="status"]')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(lineText()).toBe("Waiting for partner's approval. 2 s left.");
      rerender(
        <ProblemHintStatus {...props({ pendingHintRequest: PARTNER_REQUEST, hintDeadline })} />,
      );
      expect(screen.getByTestId("hint-consent-card")).toHaveTextContent(
        "Your partner wants a hint. 2 s left.",
      );
      act(() => {
        vi.advanceTimersByTime(1100);
      });
      expect(screen.getByTestId("hint-consent-card")).toHaveTextContent("0 s left.");
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByTestId("hint-consent-card")).toHaveTextContent("0 s left.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns focus to the hint area when the consent card is removed", () => {
    const { rerender } = render(
      <ProblemHintStatus {...props({ pendingHintRequest: PARTNER_REQUEST })} />,
    );
    screen.getByTestId("approve-hint-button").focus();
    rerender(<ProblemHintStatus {...props()} />);
    expect(screen.getByTestId("request-hint-button")).toHaveFocus();
  });

  it("is the same node before, during and after a run, and only its text changes", () => {
    const { rerender } = render(<ProblemHintStatus {...props()} />);
    const before = statusLine();
    expect(lineText()).toBe("");

    rerender(<ProblemHintStatus {...props({ executionInProgress: true })} />);
    const during = statusLine();
    expect(during).toBe(before);
    expect(lineText()).toBe(FINISH_TEXT);

    rerender(<ProblemHintStatus {...props({ executionInProgress: false })} />);
    expect(statusLine()).toBe(before);
    expect(lineText()).toBe("");
  });

  it("shows the execution message only on the status line, not as an extra block", () => {
    render(<ProblemHintStatus {...props({ executionInProgress: true })} />);
    const matches = screen.getAllByText(FINISH_TEXT);
    expect(matches).toHaveLength(1);
    expect(statusLine().contains(matches[0] ?? null)).toBe(true);
  });

  it("shows 'All hints used' on the same line when no hints are left, during a run too", () => {
    const { rerender } = render(<ProblemHintStatus {...props({ hintsUsed: 1 })} />);
    const line = statusLine();
    expect(lineText()).toBe("");

    rerender(<ProblemHintStatus {...props({ hintsUsed: 2 })} />);
    expect(statusLine()).toBe(line);
    expect(lineText()).toBe(ALL_USED_TEXT);

    rerender(<ProblemHintStatus {...props({ hintsUsed: 2, executionInProgress: true })} />);
    expect(statusLine()).toBe(line);
    expect(lineText()).toBe(ALL_USED_TEXT);
    expect(screen.queryByText(FINISH_TEXT)).toBeNull();

    rerender(<ProblemHintStatus {...props({ hintsUsed: 2, executionInProgress: false })} />);
    expect(statusLine()).toBe(line);
    expect(lineText()).toBe(ALL_USED_TEXT);
  });

  it("shows the waiting text on the line while the person's own request waits, during a run too", () => {
    const { rerender } = render(<ProblemHintStatus {...props()} />);
    const line = statusLine();

    rerender(<ProblemHintStatus {...props({ pendingHintRequest: OWN_REQUEST })} />);
    expect(statusLine()).toBe(line);
    expect(lineText()).toMatch(WAITING_TEXT);

    rerender(
      <ProblemHintStatus
        {...props({ pendingHintRequest: OWN_REQUEST, executionInProgress: true })}
      />,
    );
    expect(statusLine()).toBe(line);
    expect(lineText()).toMatch(WAITING_TEXT);
    expect(lineText()).not.toContain(FINISH_TEXT);
  });

  it("stays in the page with no text while the partner's request waits or a hint streams", () => {
    const { rerender } = render(<ProblemHintStatus {...props()} />);
    const line = statusLine();

    rerender(<ProblemHintStatus {...props({ pendingHintRequest: PARTNER_REQUEST })} />);
    expect(statusLine()).toBe(line);
    expect(lineText()).toBe("");
    expect(screen.getByTestId("hint-consent-card")).toBeInTheDocument();

    rerender(
      <ProblemHintStatus
        {...props({ pendingHintRequest: PARTNER_REQUEST, executionInProgress: true })}
      />,
    );
    expect(statusLine()).toBe(line);
    expect(lineText()).toBe("");

    rerender(
      <ProblemHintStatus {...props({ isHintStreaming: true, streamingHintText: "Use a map" })} />,
    );
    expect(statusLine()).toBe(line);
    expect(lineText()).toBe("");

    rerender(
      <ProblemHintStatus
        {...props({
          isHintStreaming: true,
          streamingHintText: "Use a map",
          executionInProgress: true,
        })}
      />,
    );
    expect(statusLine()).toBe(line);
    expect(lineText()).toBe("");

    rerender(<ProblemHintStatus {...props({ hintsUsed: 1, hintTexts: ["Use a map"] })} />);
    expect(statusLine()).toBe(line);
    expect(lineText()).toBe("");
  });

  it("R-8: the execution message and 'All hints used' land in a polite live region mounted beforehand", () => {
    const { container, rerender } = render(<ProblemHintStatus {...props({ hintsUsed: 1 })} />);
    const regionsBefore = Array.from(
      container.querySelectorAll('[aria-live="polite"], [role="status"]'),
    );

    rerender(<ProblemHintStatus {...props({ hintsUsed: 1, executionInProgress: true })} />);
    const finishRegion = screen
      .getByText(FINISH_TEXT)
      .closest('[aria-live="polite"], [role="status"]');
    expect(finishRegion).not.toBeNull();
    expect(regionsBefore).toContain(finishRegion);

    rerender(<ProblemHintStatus {...props({ hintsUsed: 2, executionInProgress: false })} />);
    const usedRegion = screen
      .getByText(ALL_USED_TEXT)
      .closest('[aria-live="polite"], [role="status"]');
    expect(usedRegion).not.toBeNull();
    expect(regionsBefore).toContain(usedRegion);
  });
});

function expectSameChildren(panel: HTMLElement, before: Element[]): void {
  const now = Array.from(panel.children);
  expect(now).toHaveLength(before.length);
  now.forEach((child, index) => {
    expect(child).toBe(before[index]);
  });
}

describe("AC-L39a: the Problem panel gets no extra block when a run starts", () => {
  it("keeps the same blocks above the description before, during and after a run", () => {
    const { rerender } = render(<ProblemPanel problem={problem} hint={props()} />);
    const panel = screen.getByTestId("problem-panel");
    const before = Array.from(panel.children);

    rerender(<ProblemPanel problem={problem} hint={props({ executionInProgress: true })} />);
    expectSameChildren(panel, before);
    expect(screen.getByText(FINISH_TEXT)).toBeInTheDocument();

    rerender(<ProblemPanel problem={problem} hint={props({ executionInProgress: false })} />);
    expectSameChildren(panel, before);
  });

  it("keeps the same blocks when the hints run out or the person's request waits", () => {
    const { rerender } = render(<ProblemPanel problem={problem} hint={props({ hintsUsed: 1 })} />);
    const panel = screen.getByTestId("problem-panel");
    const count = panel.children.length;

    rerender(<ProblemPanel problem={problem} hint={props({ hintsUsed: 2 })} />);
    expect(panel.children).toHaveLength(count);

    rerender(
      <ProblemPanel
        problem={problem}
        hint={props({ hintsUsed: 1, pendingHintRequest: OWN_REQUEST })}
      />,
    );
    expect(panel.children).toHaveLength(count);
  });
});
