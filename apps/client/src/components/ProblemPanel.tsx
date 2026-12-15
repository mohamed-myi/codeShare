import type { PublicProblem, TestCase } from "@codeshare/shared";
import { DifficultyTag } from "./DifficultyTag.tsx";
import { renderInlineCode } from "./InlineCode.tsx";
import { ProblemHintStatus, type ProblemHintStatusProps } from "./ProblemHintStatus.tsx";

interface ProblemPanelProps {
  problem: PublicProblem | null;
  emptyMessage?: string;
  visibleTestCases?: readonly TestCase[];
  parameterNames?: readonly string[];
  hint?: ProblemHintStatusProps;
}

export function ProblemPanel({
  problem,
  emptyMessage = "Select a problem to begin.",
  visibleTestCases = [],
  parameterNames = [],
  hint,
}: ProblemPanelProps) {
  if (!problem) {
    return (
      <div className="flex h-full items-center justify-center px-6 py-10">
        <p className="text-[var(--color-text-tertiary)]">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div className="space-y-8 px-6 py-8" data-testid="problem-panel">
      <div>
        <div className="flex items-center gap-3">
          <h2
            className="text-2xl leading-tight tracking-[-0.04em] text-[var(--color-text-primary)]"
            data-testid="problem-title"
          >
            {problem.title}
          </h2>
          <DifficultyTag difficulty={problem.difficulty} />
        </div>
        <span className="mt-2 inline-block text-sm text-[var(--color-text-tertiary)]">
          {problem.category}
        </span>
      </div>

      {hint && <ProblemHintStatus {...hint} />}

      <div className="whitespace-pre-wrap text-sm leading-7 text-[var(--color-text-secondary)]">
        {renderInlineCode(problem.description)}
      </div>

      {visibleTestCases
        .filter((tc) => tc.isVisible && tc.problemId === problem.id)
        .map(({ id, input, expectedOutput }, index) => {
          const keys = new Set([...parameterNames, ...Object.keys(input)]);
          const args = [...keys]
            .filter((name) => Object.hasOwn(input, name))
            .map((name) => `${name} = ${JSON.stringify(input[name])}`);
          return (
            <div key={id} className="space-y-2 text-sm [overflow-wrap:anywhere]">
              <h2 className="font-medium">Example {index + 1}</h2>
              <p className="font-mono text-[var(--color-text-secondary)]">
                Input: {args.join(", ")}
              </p>
              <p className="font-mono text-[var(--color-text-secondary)]">
                Output: {JSON.stringify(expectedOutput)}
              </p>
            </div>
          );
        })}

      {problem.constraints.length > 0 && (
        <div className="border-t border-[var(--color-border-subtle)] pt-6">
          <h3 className="mb-3 text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">
            Constraints:
          </h3>
          <ul className="list-inside list-disc space-y-1.5 text-sm leading-7 text-[var(--color-text-secondary)]">
            {problem.constraints.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}

      {problem.source === "user_submitted" && problem.sourceUrl && (
        <p className="text-xs text-[var(--color-text-tertiary)]">
          Problem sourced from{" "}
          <a
            href={problem.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--color-accent-text)] underline"
          >
            LeetCode
          </a>
        </p>
      )}
    </div>
  );
}
