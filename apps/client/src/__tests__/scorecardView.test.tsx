import type { Scorecard } from "@codeshare/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { formatDuration, ScorecardModal } from "../components/ScorecardModal.tsx";
import { initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

const scorecard: Scorecard = {
  correctness: {
    score: 0,
    passed: 0,
    total: 0,
    runAttempts: 0,
    submitAttempts: 0,
    customTestsAdded: 0,
  },
  complexity: { score: 3, evidence: [] },
  codeQuality: { score: 2, evidence: [] },
  edgeCases: { score: 1, evidence: [] },
  communication: { score: 2, evidence: [] },
  summary: "Short summary.",
  strengths: ["Clear plan"],
  improvements: ["Test more"],
  problemTitle: "Two Sum",
  durationMs: 60_000,
  generatedAt: "2026-12-01T10:00:00.000Z",
};

describe("SCORECARD_VIEW", () => {
  it("does nothing before any scorecard arrived", () => {
    const state = roomReducer(initialRoomState, { type: "SCORECARD_VIEW" });
    expect(state).toBe(initialRoomState);
  });

  it("reopens the last scorecard after it was dismissed", () => {
    let state = roomReducer(initialRoomState, { type: "SCORECARD_READY", payload: scorecard });
    state = roomReducer(state, { type: "SCORECARD_DISMISS" });
    expect(state.scorecard).toBeNull();
    expect(state.latestScorecard).toEqual(scorecard);

    state = roomReducer(state, { type: "SCORECARD_VIEW" });
    expect(state.scorecard).toEqual(scorecard);
  });
});

describe("formatDuration", () => {
  it.each([
    [-5, "under 1 min"],
    [59_999, "under 1 min"],
    [60_000, "1 min 0 s"],
    [61_000, "1 min 1 s"],
    [900_000, "15 min 0 s"],
    [3_725_000, "62 min 5 s"],
  ])("formats %i ms as %s", (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});

describe("ScorecardModal copy", () => {
  it("copies 'Not scored' for Correctness and the role's labels", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

    render(<ScorecardModal scorecard={scorecard} viewer="interviewer" onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("scorecard-copy-button"));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalled();
    });
    const markdown = writeText.mock.calls[0][0] as string;
    expect(markdown).toContain("**Correctness**: Not scored: the code never ran");
    expect(markdown).toContain("Duration: 1 min");
    expect(markdown).toContain("What the candidate did well:");
    expect(markdown).not.toMatch(/\byou\b/i);
    vi.unstubAllGlobals();
  });
});

describe("ScorecardModal summary line", () => {
  const longSummary =
    "You found the hash map approach quickly. You explained the complexity well. Next time, list the edge cases before you code.";

  it("clamps a multi-sentence summary to 1 line at the top, with the full text in the DOM", () => {
    render(<ScorecardModal scorecard={{ ...scorecard, summary: longSummary }} onClose={vi.fn()} />);

    const summary = screen.getByTestId("scorecard-summary");
    expect(summary.textContent).toBe(longSummary);
    expect(summary.className).toContain("line-clamp-1");
    expect(screen.getAllByText(longSummary)).toHaveLength(1);
  });

  it("expands the summary in place and collapses it again", () => {
    render(<ScorecardModal scorecard={{ ...scorecard, summary: longSummary }} onClose={vi.fn()} />);

    const toggle = screen.getByRole("button", { name: "Show full summary" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    const collapse = screen.getByRole("button", { name: "Show less" });
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("scorecard-summary").className).not.toContain("line-clamp-1");

    fireEvent.click(collapse);
    expect(screen.getByTestId("scorecard-summary").className).toContain("line-clamp-1");
  });
});
