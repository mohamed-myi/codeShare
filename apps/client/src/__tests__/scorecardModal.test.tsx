import type { Scorecard } from "@codeshare/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
