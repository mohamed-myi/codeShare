import type { Scorecard, ScorecardDimension } from "@codeshare/shared";
import { Check, Copy, X } from "lucide-react";
import { useState } from "react";

interface ScorecardModalProps {
  scorecard: Scorecard;
  onClose: () => void;
}

const DIMENSION_LABELS: Array<{ key: keyof Scorecard & string; label: string }> = [
  { key: "complexity", label: "Complexity analysis" },
  { key: "codeQuality", label: "Code quality" },
  { key: "edgeCases", label: "Edge cases" },
  { key: "communication", label: "Communication" },
];

function ScoreDots({ score }: { score: number }) {
  return (
    <span role="img" className="flex items-center gap-1" aria-label={`${score} out of 4`}>
      {[1, 2, 3, 4].map((step) => (
        <span
          key={step}
          aria-hidden="true"
          className={`h-1.5 w-4 rounded-full ${
            step <= score ? "bg-[var(--color-text-primary)]" : "bg-[var(--color-border-strong)]"
          }`}
        />
      ))}
    </span>
  );
}

function DimensionRow({ label, dimension }: { label: string; dimension: ScorecardDimension }) {
  return (
    <div className="flex flex-col gap-1 border-b border-[var(--color-border-subtle)] py-3 last:border-b-0">
      <div className="flex items-center justify-between">
        <span className="text-sm text-[var(--color-text-primary)]">{label}</span>
        <ScoreDots score={dimension.score} />
      </div>
      {dimension.evidence.length > 0 ? (
        <ul className="list-inside list-disc text-xs text-[var(--color-text-secondary)]">
          {dimension.evidence.slice(0, 3).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function toMarkdown(scorecard: Scorecard): string {
  const dimension = (label: string, d: ScorecardDimension) =>
    `- **${label}**: ${d.score}/4${d.evidence.length > 0 ? ` -- ${d.evidence.join("; ")}` : ""}`;
  return [
    `# Interview Scorecard: ${scorecard.problemTitle}`,
    "",
    `Duration: ${Math.round(scorecard.durationMs / 60_000)} min`,
    "",
    `- **Correctness**: ${scorecard.correctness.score}/4 (${scorecard.correctness.passed}/${scorecard.correctness.total} tests, ${scorecard.correctness.submitAttempts} submissions)`,
    dimension("Complexity analysis", scorecard.complexity),
    dimension("Code quality", scorecard.codeQuality),
    dimension("Edge cases", scorecard.edgeCases),
    dimension("Communication", scorecard.communication),
    "",
    `**Summary**: ${scorecard.summary}`,
    "",
    `**Strengths**: ${scorecard.strengths.join("; ") || "--"}`,
    `**Improvements**: ${scorecard.improvements.join("; ") || "--"}`,
  ].join("\n");
}

export function ScorecardModal({ scorecard, onClose }: ScorecardModalProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(toMarkdown(scorecard));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      // Clipboard unavailable (permissions/insecure context); ignore.
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Interview scorecard"
      data-testid="scorecard-modal"
    >
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-bg-secondary)]">
        <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] px-5 py-4">
          <div>
            <h2 className="text-base text-[var(--color-text-primary)]">Interview Scorecard</h2>
            <p className="text-xs text-[var(--color-text-tertiary)]">
              {scorecard.problemTitle} · {Math.round(scorecard.durationMs / 60_000)} min
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scorecard"
            className="ui-ghost-button px-1 py-1"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-2">
          <div className="flex flex-col gap-1 border-b border-[var(--color-border-subtle)] py-3">
            <div className="flex items-center justify-between">
              <span className="text-sm text-[var(--color-text-primary)]">Correctness</span>
              <ScoreDots score={scorecard.correctness.score} />
            </div>
            <p className="text-xs text-[var(--color-text-secondary)]">
              {scorecard.correctness.passed}/{scorecard.correctness.total} tests passed ·{" "}
              {scorecard.correctness.submitAttempts} submission
              {scorecard.correctness.submitAttempts === 1 ? "" : "s"} ·{" "}
              {scorecard.correctness.runAttempts} runs · {scorecard.correctness.customTestsAdded}{" "}
              custom tests added
            </p>
          </div>

          {DIMENSION_LABELS.map(({ key, label }) => (
            <DimensionRow
              key={key}
              label={label}
              dimension={scorecard[key] as ScorecardDimension}
            />
          ))}

          <div className="flex flex-col gap-2 py-3 text-sm text-[var(--color-text-secondary)]">
            <p>{scorecard.summary}</p>
            {scorecard.strengths.length > 0 ? (
              <p className="text-xs">
                <span className="text-[var(--color-success-text)]">Strengths:</span>{" "}
                {scorecard.strengths.join(" · ")}
              </p>
            ) : null}
            {scorecard.improvements.length > 0 ? (
              <p className="text-xs">
                <span className="text-[var(--color-warning-text)]">Improve:</span>{" "}
                {scorecard.improvements.join(" · ")}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--color-border-subtle)] px-5 py-3">
          <button
            type="button"
            data-testid="scorecard-copy-button"
            onClick={handleCopy}
            className="ui-ghost-button px-2 py-1.5 text-xs"
          >
            {copied ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            {copied ? "Copied" : "Copy as Markdown"}
          </button>
          <button type="button" onClick={onClose} className="ui-flat-button px-3 py-1.5 text-xs">
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
