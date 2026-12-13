import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ProblemHintStatus,
  type ProblemHintStatusProps,
} from "../components/ProblemHintStatus.tsx";

// AC-F55: "Finish the current execution before requesting a hint" only shows when hints remain.
// With none left, the text says no hints are left.

const FINISH_TEXT = /Finish the current execution before requesting a hint/i;
const NO_HINTS_LEFT = /no hints (are )?left|all hints used/i;

function props(overrides: Partial<ProblemHintStatusProps>): ProblemHintStatusProps {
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

describe("AC-F55: hint text while code runs", () => {
  it("asks to finish the run only while hints remain, and says none are left otherwise", () => {
    const { rerender } = render(
      <ProblemHintStatus {...props({ hintsUsed: 1, executionInProgress: true })} />,
    );
    expect(screen.getByText(FINISH_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(NO_HINTS_LEFT)).toBeNull();

    rerender(<ProblemHintStatus {...props({ hintsUsed: 2, executionInProgress: true })} />);

    expect(screen.queryByText(FINISH_TEXT)).toBeNull();
    expect(screen.getByText(NO_HINTS_LEFT)).toBeInTheDocument();
  });

  it("never asks to finish the run when the limit is already passed", () => {
    render(<ProblemHintStatus {...props({ hintsUsed: 5, executionInProgress: true })} />);

    expect(screen.queryByText(FINISH_TEXT)).toBeNull();
    expect(screen.getByText(NO_HINTS_LEFT)).toBeInTheDocument();
  });
});
