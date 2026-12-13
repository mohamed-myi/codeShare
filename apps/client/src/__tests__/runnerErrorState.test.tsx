import { ExecutionErrorType, RUNNER_UNAVAILABLE_MESSAGE } from "@codeshare/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ProblemHintStatus } from "../components/ProblemHintStatus.tsx";
import { ResultsPanel } from "../components/ResultsPanel.tsx";
import { initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

const runnerError = {
  errorType: ExecutionErrorType.RUNNER_UNAVAILABLE,
  message: "Judge0 HTTP 502",
};

describe("runner error state", () => {
  it("never keeps the payload text, even for a stale runner error", () => {
    const running = { ...initialRoomState, executionInProgress: true, lastError: "Old error" };
    const fresh = roomReducer(running, { type: "EXECUTION_ERROR", payload: runnerError });
    const stale = roomReducer(running, {
      type: "EXECUTION_ERROR",
      payload: runnerError,
      isStale: true,
    });

    expect(fresh).toMatchObject({
      lastError: null,
      isRunnerUnavailable: true,
      executionInProgress: false,
    });
    expect(stale).toMatchObject({ lastError: null, isRunnerUnavailable: true });
  });

  it("is replaced by a later error the user caused", () => {
    const failed = roomReducer(initialRoomState, { type: "EXECUTION_ERROR", payload: runnerError });
    const limited = roomReducer(failed, {
      type: "EXECUTION_ERROR",
      payload: { errorType: ExecutionErrorType.TIMEOUT, message: "Time limit exceeded." },
    });

    expect(limited).toMatchObject({
      isRunnerUnavailable: false,
      lastError: "Time limit exceeded.",
    });
  });

  it("stays on a stale result, which is older than the runner error", () => {
    const failed = roomReducer(initialRoomState, { type: "EXECUTION_ERROR", payload: runnerError });
    const next = roomReducer(failed, {
      type: "EXECUTION_RESULT",
      isStale: true,
      payload: { type: "run", passed: 0, total: 0, cases: [], userStdout: "" },
    });

    expect(next.isRunnerUnavailable).toBe(true);
  });
});

describe("ResultsPanel runner error", () => {
  function renderPanel(onRetry?: () => void) {
    return render(
      <MemoryRouter>
        <ResultsPanel
          executionResult={null}
          executionInProgress={false}
          lastError={null}
          isRunnerUnavailable
          onRetry={onRetry}
        />
      </MemoryRouter>,
    );
  }

  it("announces the fixed text as an alert and runs again on Retry", async () => {
    const onRetry = vi.fn();
    renderPanel(onRetry);

    expect(screen.getByRole("alert")).toHaveTextContent(RUNNER_UNAVAILABLE_MESSAGE);
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("disables Retry when running isn't allowed", () => {
    renderPanel(undefined);

    expect(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
  });

  it("shows the running state over a runner error", () => {
    render(
      <MemoryRouter>
        <ResultsPanel
          executionResult={null}
          executionInProgress
          lastError={null}
          isRunnerUnavailable
        />
      </MemoryRouter>,
    );

    expect(screen.queryByText(RUNNER_UNAVAILABLE_MESSAGE)).toBeNull();
    expect(screen.getByTestId("execution-running-state")).toBeInTheDocument();
  });
});

describe("hint text while code runs", () => {
  it("says no hints are left, not to finish the run, when the limit is 0", () => {
    render(
      <ProblemHintStatus
        hintsUsed={0}
        hintLimit={0}
        pendingHintRequest={null}
        isHintStreaming={false}
        executionInProgress
        hintTexts={[]}
        streamingHintText=""
        currentUserId="u1"
        mode="collaboration"
        onRequestHint={vi.fn()}
        onApproveHint={vi.fn()}
        onDenyHint={vi.fn()}
      />,
    );

    expect(screen.queryByText(/Finish the current execution/)).toBeNull();
    expect(screen.getByText("All hints used")).toBeInTheDocument();
  });
});
