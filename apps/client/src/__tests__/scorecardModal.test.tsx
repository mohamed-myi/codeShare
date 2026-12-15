import type { Scorecard } from "@codeshare/shared";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ScorecardModal } from "../components/ScorecardModal.tsx";

const scorecard: Scorecard = {
  correctness: {
    score: 4,
    passed: 10,
    total: 10,
    runAttempts: 3,
    submitAttempts: 1,
    customTestsAdded: 2,
  },
  complexity: { score: 3, evidence: ["Identified O(n) after prompting"] },
  codeQuality: { score: 4, evidence: ["Clear naming"] },
  edgeCases: { score: 2, evidence: ["Missed empty input"] },
  communication: { score: 3, evidence: ["Explained approach up front"] },
  summary: "Solid solve with room to grow on edge cases.",
  strengths: ["Clean code"],
  improvements: ["Enumerate edge cases first"],
  problemTitle: "Two Sum",
  durationMs: 900_000,
  generatedAt: new Date().toISOString(),
};

describe("ScorecardModal", () => {
  it("renders all dimensions with evidence and correctness stats", () => {
    render(<ScorecardModal scorecard={scorecard} onClose={vi.fn()} />);

    expect(screen.getByText("Interview Scorecard")).toBeDefined();
    expect(screen.getByText(/Two Sum · 15 min/)).toBeDefined();
    expect(screen.getByText(/10\/10 tests passed/)).toBeDefined();
    expect(screen.getByText("Complexity analysis")).toBeDefined();
    expect(screen.getByText("Communication")).toBeDefined();
    expect(screen.getByText("Identified O(n) after prompting")).toBeDefined();
    expect(screen.getByText(/Solid solve/)).toBeDefined();
  });

  it("closes via the Done button", () => {
    const onClose = vi.fn();
    render(<ScorecardModal scorecard={scorecard} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("copies a markdown summary to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

    render(<ScorecardModal scorecard={scorecard} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("scorecard-copy-button"));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalled();
    });
    const markdown = writeText.mock.calls[0][0] as string;
    expect(markdown).toContain("# Interview Scorecard: Two Sum");
    expect(markdown).toContain("**Correctness**: 4/4");
    expect(markdown).toContain("Communication");
    vi.unstubAllGlobals();
  });
});

it("makes the final problem and scope of correctness explicit on screen and in Markdown", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    const { rerender } = render(<ScorecardModal scorecard={scorecard} onClose={vi.fn()} />);
    expect(screen.getByText("Scored on Two Sum · 15 min 0 s")).toBeVisible();
    rerender(<ScorecardModal scorecard={{ ...scorecard, problemCount: 3 }} onClose={vi.fn()} />);
    const scope = "Scored on Two Sum (last of 3 problems)";
    expect(screen.getByText(`${scope} · 15 min 0 s`)).toBeVisible();
    expect(screen.getByText("Correctness (last problem)")).toBeVisible();
    await act(async () => {
      fireEvent.click(screen.getByTestId("scorecard-copy-button"));
    });
    expect(writeText.mock.calls[0][0]).toContain(`# Interview Scorecard: Two Sum\n${scope}`);
    expect(writeText.mock.calls[0][0]).toContain("**Correctness (last problem)**: 4/4");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("announces each copy inside the dialog and resets two seconds after the last success", async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    const view = render(<ScorecardModal scorecard={scorecard} onClose={vi.fn()} />);
    const live = within(screen.getByRole("dialog")).getByRole("status");
    const button = screen.getByTestId("scorecard-copy-button");
    const copy = () =>
      act(async () => {
        fireEvent.click(button);
      });
    await copy();
    expect(live).toHaveTextContent("Copied");
    const first = live.firstChild;
    act(() => vi.advanceTimersByTime(1500));
    await copy();
    expect(live.firstChild).not.toBe(first);
    act(() => vi.advanceTimersByTime(1999));
    expect(live).toHaveTextContent("Copied");
    act(() => vi.advanceTimersByTime(1));
    expect(button).toHaveAccessibleName("Copy as Markdown");
    expect(live).toBeEmptyDOMElement();
    await copy();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("does not announce an unsuccessful copy", async () => {
  const writeText = vi.fn().mockRejectedValue(new Error("clipboard denied"));
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    render(<ScorecardModal scorecard={scorecard} onClose={vi.fn()} />);
    const button = screen.getByTestId("scorecard-copy-button");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button).toHaveAccessibleName("Copy as Markdown");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("only offers expansion when the measured summary overflows", () => {
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(22);
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(22);
  try {
    render(<ScorecardModal scorecard={scorecard} onClose={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Show full summary" })).toBeNull();
    scroll.mockReturnValue(44);
    fireEvent(window, new Event("resize"));
    fireEvent.click(screen.getByRole("button", { name: "Show full summary" }));
    scroll.mockReturnValue(22);
    fireEvent(window, new Event("resize"));
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.queryByRole("button", { name: "Show full summary" })).toBeNull();
  } finally {
    height.mockRestore();
    scroll.mockRestore();
  }
});
