import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderInlineCode } from "../components/InlineCode.tsx";
import {
  ProblemHintStatus,
  type ProblemHintStatusProps,
} from "../components/ProblemHintStatus.tsx";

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

function renderText(text: string, options?: { isStreaming?: boolean }) {
  return render(<p data-testid="text">{renderInlineCode(text, options)}</p>);
}

describe("c3 entry 10: inline code without raw backticks", () => {
  it("renders a double-backtick span as code", () => {
    renderText("Try ``x`` here");

    expect(screen.getByTestId("text").querySelector("code")?.textContent).toBe("x");
    expect(screen.getByTestId("text").textContent).toBe("Try x here");
  });

  it("keeps a single backtick inside a double-backtick span", () => {
    renderText("``a`b``");

    expect(screen.getByTestId("text").querySelector("code")?.textContent).toBe("a`b");
  });

  it("holds back an unclosed span while streaming", () => {
    renderText("use `di", { isStreaming: true });

    expect(screen.getByTestId("text").textContent).toBe("use ");
    expect(screen.getByTestId("text").querySelector("code")).toBeNull();
  });

  it("holds back a span whose closing run is shorter while streaming", () => {
    renderText("a ``b` c", { isStreaming: true });

    expect(screen.getByTestId("text").textContent).toBe("a ");
  });

  it("still renders closed spans before the held part while streaming", () => {
    renderText("`a` and `b", { isStreaming: true });

    expect(screen.getByTestId("text").querySelector("code")?.textContent).toBe("a");
    expect(screen.getByTestId("text").textContent).toBe("a and ");
  });

  it("shows an unclosed backtick as text once the text is complete", () => {
    renderText("a `b");

    expect(screen.getByTestId("text").textContent).toBe("a `b");
  });
});

// AC-M9c changes the finished half: the list isn't a live region; the Solver page announces a
// live hint once.
describe("c3 entry 11: no hint text is in a live region of the list", () => {
  it("keeps the streaming text and the finished hint outside any live region", () => {
    const { rerender } = render(
      <ProblemHintStatus {...props({ isHintStreaming: true, streamingHintText: "Use a `dict" })} />,
    );
    const streaming = screen.getByTestId("hint-output");
    expect(streaming.closest("[aria-live]")).toBeNull();
    expect(streaming.textContent).toBe("Use a ");
    expect(document.querySelector("[aria-busy]")).toBeNull();
    expect(document.querySelector('[aria-live="polite"]')).not.toBeNull();

    rerender(<ProblemHintStatus {...props({ hintsUsed: 1, hintTexts: ["Use a `dict`."] })} />);

    const done = screen.getByTestId("hint-output");
    expect(done.closest("[aria-live]")).toBeNull();
    expect(done.querySelector("code")?.textContent).toBe("dict");
  });
});
