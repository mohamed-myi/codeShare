import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ProblemHintStatus,
  type ProblemHintStatusProps,
} from "../components/ProblemHintStatus.tsx";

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

describe("hint status line edge cases", () => {
  it("is not rendered in interview mode", () => {
    render(<ProblemHintStatus {...props({ mode: "interview", executionInProgress: true })} />);
    expect(screen.queryByTestId("hint-status-line")).toBeNull();
    expect(screen.queryByText(/Finish the current execution/)).toBeNull();
  });

  it("shows no text while a hint streams during a run with no hints left", () => {
    render(
      <ProblemHintStatus
        {...props({
          hintsUsed: 2,
          isHintStreaming: true,
          executionInProgress: true,
        })}
      />,
    );
    expect(screen.getByTestId("hint-status-line").textContent).toBe("");
  });

  it("keeps 1 line of height when empty", () => {
    render(<ProblemHintStatus {...props()} />);
    expect(screen.getByTestId("hint-status-line").className).toContain("min-h-5");
  });
});
