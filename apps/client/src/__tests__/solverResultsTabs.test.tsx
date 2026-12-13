import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SolverResultsTabs } from "../components/SolverResultsTabs.tsx";

describe("SolverResultsTabs", () => {
  it("offers the AI interviewer tab by default", () => {
    render(<SolverResultsTabs activeTab="results" onTabChange={vi.fn()} />);
    expect(screen.getByTestId("results-tab-interviewer")).toBeDefined();
  });

  it("leaves out the AI interviewer tab when the chat has its own column", () => {
    render(
      <SolverResultsTabs
        activeTab="results"
        onTabChange={vi.fn()}
        interviewerUnread={3}
        showInterviewerTab={false}
      />,
    );
    expect(screen.queryByTestId("results-tab-interviewer")).toBeNull();
    expect(screen.queryByTestId("interviewer-unread-badge")).toBeNull();
    expect(screen.getByTestId("results-tab-testcases")).toBeDefined();
    expect(screen.getByTestId("results-tab-results")).toBeDefined();
  });
});
