import type {
  CaseResult,
  ExecutionResult,
  ExecutionStartedBy,
  RunResult,
  SubmitResult,
} from "@codeshare/shared";
import { RUNNER_UNAVAILABLE_MESSAGE } from "@codeshare/shared";
import { Check, Loader2, X } from "lucide-react";
import { Link } from "react-router-dom";

interface ResultsPanelProps {
  executionResult: ExecutionResult | null;
  executionInProgress: boolean;
  lastError: string | null;
  /** Who started the run in progress. Older servers don't say. */
  executionStartedBy?: ExecutionStartedBy;
  /** The last run failed outside the user's code; shows the fixed runner text. */
  isRunnerUnavailable?: boolean;
  /** Runs the code again. Omitted while running isn't allowed. */
  onRetry?: () => void;
}

function runningText(startedBy: ExecutionStartedBy | undefined): string {
  if (!startedBy) return "Running...";
  const action = startedBy.executionType === "submit" ? "submitting" : "running visible tests";
  return `${startedBy.displayName} is ${action}...`;
}

export function ResultsPanel({
  executionResult,
  executionInProgress,
  lastError,
  executionStartedBy,
  isRunnerUnavailable = false,
  onRetry,
}: ResultsPanelProps) {
  if (executionInProgress) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <div
          className="flex items-center gap-2 text-sm text-[var(--color-text-tertiary)]"
          data-testid="execution-running-state"
          role="status"
        >
          <Loader2 size={16} className="animate-spin" />
          {runningText(executionStartedBy)}
        </div>
      </div>
    );
  }

  if (isRunnerUnavailable) {
    return <RunnerErrorView onRetry={onRetry} />;
  }

  if (lastError) {
    return (
      <div className="p-4" data-testid="results-panel">
        <div className="border-l border-[var(--color-error)] pl-4 text-sm text-[var(--color-error-text)]">
          {lastError}
        </div>
      </div>
    );
  }

  if (!executionResult) {
    return (
      <div className="flex h-full items-center justify-center p-4" data-testid="results-panel">
        <p className="text-sm text-[var(--color-text-tertiary)]">
          No results yet. Run or submit your code.
        </p>
      </div>
    );
  }

  if (executionResult.type === "run") {
    return <RunResultView result={executionResult} />;
  }

  return <SubmitResultView result={executionResult} />;
}

function RunnerErrorView({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="p-4" data-testid="results-panel">
      <div
        className="border-l border-[var(--color-error)] pl-4 text-sm text-[var(--color-error-text)]"
        role="alert"
        data-testid="runner-error"
      >
        {RUNNER_UNAVAILABLE_MESSAGE}
      </div>
      <div className="mt-3 flex items-center gap-4 pl-4">
        <button
          type="button"
          className="ui-flat-button px-3 py-1.5 text-xs"
          onClick={onRetry}
          disabled={!onRetry}
        >
          Retry
        </button>
        {/* A new tab, so the room isn't left without the leave confirm. */}
        <Link
          to="/status"
          target="_blank"
          rel="noopener noreferrer"
          className="ui-ghost-button text-xs"
        >
          Status
        </Link>
      </div>
    </div>
  );
}

function RunResultView({ result }: { result: RunResult }) {
  const allPassed = result.passed === result.total;

  return (
    <div className="overflow-y-auto px-4 py-5" data-testid="results-panel">
      <div className="mb-2 flex items-center gap-2">
        {allPassed ? (
          <Check size={16} className="text-[var(--color-success)]" />
        ) : (
          <X size={16} className="text-[var(--color-error)]" />
        )}
        <span
          className={`text-sm ${allPassed ? "text-[var(--color-success-text)]" : "text-[var(--color-error-text)]"}`}
        >
          {result.passed}/{result.total} passed
        </span>
      </div>

      <div className="space-y-4">
        {result.cases.map((c) => (
          <CaseResultView key={c.index} caseResult={c} />
        ))}
      </div>

      {result.userStdout && (
        <div className="mt-3 border-t border-[var(--color-border-subtle)] pt-2">
          <h4 className="mb-2 text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">
            Console Output
          </h4>
          <pre className="whitespace-pre-wrap border-l border-[var(--color-border-subtle)] pl-4 font-[var(--font-family-mono)] text-xs leading-6 text-[var(--color-text-secondary)]">
            {result.userStdout}
          </pre>
          {result.output?.hasTruncatedUserStdout && (
            <div className="mt-2 text-xs text-[var(--color-warning-text)]">
              Console output truncated.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CaseResultView({ caseResult }: { caseResult: CaseResult }) {
  return (
    <div className="border-l border-[var(--color-border-subtle)] pl-4 text-xs">
      <div className="mb-1 flex items-center gap-2">
        {caseResult.passed ? (
          <Check size={12} className="text-[var(--color-success)]" />
        ) : (
          <X size={12} className="text-[var(--color-error)]" />
        )}
        <span
          className={
            caseResult.passed
              ? "text-[var(--color-success-text)]"
              : "text-[var(--color-error-text)]"
          }
        >
          {caseResult.passed ? "Pass" : "Fail"}
        </span>
        <span className="text-[var(--color-text-tertiary)]">Case {caseResult.index + 1}</span>
        <span className="text-[var(--color-text-tertiary)]">{caseResult.elapsedMs}ms</span>
        {caseResult.slow && <span className="text-[var(--color-warning-text)]">Slow</span>}
      </div>

      {caseResult.error && (
        <>
          <pre className="mt-2 whitespace-pre-wrap font-[var(--font-family-mono)] text-xs leading-6 text-[var(--color-error-text)]">
            {caseResult.error}
          </pre>
          {caseResult.isErrorTruncated && (
            <div className="mt-2 text-xs text-[var(--color-warning-text)]">
              Error output truncated.
            </div>
          )}
        </>
      )}

      {!caseResult.error && !caseResult.passed && (
        <div className="mt-1 space-y-1 text-xs">
          {caseResult.input && (
            <div>
              <span className="font-medium text-[var(--color-text-tertiary)]">Input: </span>
              <span className="font-[var(--font-family-mono)] text-[var(--color-text-secondary)]">
                {caseResult.input}
              </span>
            </div>
          )}
          <div>
            <span className="font-medium text-[var(--color-text-tertiary)]">Expected: </span>
            <span className="font-[var(--font-family-mono)] text-[var(--color-text-secondary)]">
              {caseResult.expected}
            </span>
          </div>
          <div>
            <span className="font-medium text-[var(--color-text-tertiary)]">Got: </span>
            <span className="font-[var(--font-family-mono)] text-[var(--color-text-secondary)]">
              {caseResult.got}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function SubmitResultView({ result }: { result: SubmitResult }) {
  const allPassed = result.passed === result.total;

  return (
    <div className="overflow-y-auto px-4 py-5" data-testid="results-panel">
      <div className="mb-2 flex items-center gap-2">
        {allPassed ? (
          <Check size={16} className="text-[var(--color-success)]" />
        ) : (
          <X size={16} className="text-[var(--color-error)]" />
        )}
        <span
          className={`text-sm ${allPassed ? "text-[var(--color-success-text)]" : "text-[var(--color-error-text)]"}`}
        >
          {result.passed}/{result.total} passed
        </span>
      </div>

      {result.firstFailure && (
        <div className="border-l border-[var(--color-error)] pl-4 text-xs">
          <div className="mb-1 text-[var(--color-error-text)]">
            First failure: Case {result.firstFailure.index + 1}
          </div>
          {result.firstFailure.input && (
            <div>
              <span className="font-medium text-[var(--color-text-tertiary)]">Input: </span>
              <span className="font-[var(--font-family-mono)] text-[var(--color-text-secondary)]">
                {result.firstFailure.input}
              </span>
            </div>
          )}
          <div>
            <span className="font-medium text-[var(--color-text-tertiary)]">Expected: </span>
            <span className="font-[var(--font-family-mono)] text-[var(--color-text-secondary)]">
              {result.firstFailure.expected}
            </span>
          </div>
          <div>
            <span className="font-medium text-[var(--color-text-tertiary)]">Got: </span>
            <span className="font-[var(--font-family-mono)] text-[var(--color-text-secondary)]">
              {result.firstFailure.got}
            </span>
          </div>
          {result.firstFailure.isErrorTruncated && (
            <div className="mt-2 text-[var(--color-warning-text)]">Error output truncated.</div>
          )}
        </div>
      )}
    </div>
  );
}
