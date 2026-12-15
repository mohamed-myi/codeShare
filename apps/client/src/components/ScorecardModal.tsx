import type { Scorecard, ScorecardDimension } from "@codeshare/shared";
import { Check, Copy, X } from "lucide-react";
import { useState } from "react";
import { ICON_BUTTON_CLASS } from "../lib/iconButton.ts";
import { Dialog, DialogTitle } from "./Dialog.tsx";

/** Who reads the scorecard: the candidate is addressed as "you", the interviewer reads "the candidate". */
export type ScorecardViewer = "candidate" | "interviewer";

interface ScorecardModalProps {
  scorecard: Scorecard;
  /** Defaults to "candidate", which addresses the reader as "you". */
  viewer?: ScorecardViewer;
  onClose: () => void;
}

// The scorecard's own labels. Text written by the AI is shown as it arrives.
const LABELS = {
  candidate: {
    heading: "How you did",
    strengths: "What you did well:",
    improvements: "What you can improve:",
  },
  interviewer: {
    heading: "How the candidate did",
    strengths: "What the candidate did well:",
    improvements: "What the candidate can improve:",
  },
} as const;

const NOT_SCORED = "Not scored: the code never ran";

/** "under 1 min" below 60 seconds, otherwise minutes and seconds, such as "4 min 12 s". */
export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.floor(Math.max(0, durationMs) / 1000);
  if (totalSeconds < 60) {
    return "under 1 min";
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} min ${seconds} s`;
}

/** Correctness has no score when no test ran. */
function isCorrectnessScored(scorecard: Scorecard): boolean {
  return scorecard.correctness.total > 0;
}

const DIMENSION_LABELS: Array<{ key: keyof Scorecard & string; label: string }> = [
  { key: "complexity", label: "Complexity analysis" },
  { key: "codeQuality", label: "Code quality" },
  { key: "edgeCases", label: "Edge cases" },
  { key: "communication", label: "Communication" },
];

function ScoreDots({ score }: { score: number }) {
  return (
    <span className="flex items-center gap-2">
      {/* Keeps the number a separate word from the label in the row's text. */}{" "}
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
      <span aria-hidden="true" className="font-mono text-xs text-[var(--color-text-secondary)]">
        {score}/4
      </span>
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

function toMarkdown(scorecard: Scorecard, viewer: ScorecardViewer): string {
  const labels = LABELS[viewer];
  const dimension = (label: string, d: ScorecardDimension) =>
    `- **${label}**: ${d.score}/4${d.evidence.length > 0 ? ` -- ${d.evidence.join("; ")}` : ""}`;
  return [
    `# Interview Scorecard: ${scorecard.problemTitle}`,
    "",
    `Duration: ${formatDuration(scorecard.durationMs)}`,
    "",
    `**Summary**: ${scorecard.summary}`,
    "",
    isCorrectnessScored(scorecard)
      ? `- **Correctness**: ${scorecard.correctness.score}/4 (${scorecard.correctness.passed}/${scorecard.correctness.total} tests, ${scorecard.correctness.submitAttempts} submissions)`
      : `- **Correctness**: ${NOT_SCORED}`,
    dimension("Complexity analysis", scorecard.complexity),
    dimension("Code quality", scorecard.codeQuality),
    dimension("Edge cases", scorecard.edgeCases),
    dimension("Communication", scorecard.communication),
    "",
    `**${labels.strengths}** ${scorecard.strengths.join("; ") || "--"}`,
    `**${labels.improvements}** ${scorecard.improvements.join("; ") || "--"}`,
  ].join("\n");
}

export function ScorecardModal({ scorecard, viewer = "candidate", onClose }: ScorecardModalProps) {
  const [copied, setCopied] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const labels = LABELS[viewer];
  const scored = isCorrectnessScored(scorecard);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(toMarkdown(scorecard, viewer));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      // Clipboard unavailable (permissions/insecure context); ignore.
    }
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-bg-secondary)]"
      testId="scorecard-modal"
    >
      <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] px-5 py-4">
        <div>
          <DialogTitle className="text-base text-[var(--color-text-primary)]">
            Interview Scorecard
          </DialogTitle>
          <p className="text-xs text-[var(--color-text-tertiary)]">
            {scorecard.problemTitle} · {formatDuration(scorecard.durationMs)}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close scorecard"
          className={`ui-ghost-button ${ICON_BUTTON_CLASS} px-1 py-1`}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-2">
        {/* The AI writes 2 to 3 sentences. The top shows 1 line, and the full text stays in place for screen readers and when expanded. */}
        <div className="flex flex-col items-start gap-1 border-b border-[var(--color-border-subtle)] py-3">
          <p
            id="scorecard-summary"
            data-testid="scorecard-summary"
            className={`w-full min-w-0 text-sm text-[var(--color-text-primary)] ${
              summaryExpanded ? "" : "line-clamp-1"
            }`}
          >
            {scorecard.summary}
          </p>
          <button
            type="button"
            aria-expanded={summaryExpanded}
            aria-controls="scorecard-summary"
            onClick={() => setSummaryExpanded((expanded) => !expanded)}
            className="ui-ghost-button px-1 py-0.5 text-xs"
          >
            {summaryExpanded ? "Show less" : "Show full summary"}
          </button>
        </div>
        <p className="pt-3 text-xs text-[var(--color-text-tertiary)]">{labels.heading}</p>
        <div className="flex flex-col gap-1 border-b border-[var(--color-border-subtle)] py-3">
          <div className="flex items-center justify-between">
            <span className="text-sm text-[var(--color-text-primary)]">Correctness</span>
            {scored ? (
              <ScoreDots score={scorecard.correctness.score} />
            ) : (
              <span className="text-xs text-[var(--color-text-tertiary)]">{NOT_SCORED}</span>
            )}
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
          <DimensionRow key={key} label={label} dimension={scorecard[key] as ScorecardDimension} />
        ))}

        <div className="flex flex-col gap-2 py-3 text-sm text-[var(--color-text-secondary)]">
          {scorecard.strengths.length > 0 ? (
            <p className="text-xs">
              <span className="text-[var(--color-success-text)]">{labels.strengths}</span>{" "}
              {scorecard.strengths.join(" · ")}
            </p>
          ) : null}
          {scorecard.improvements.length > 0 ? (
            <p className="text-xs">
              <span className="text-[var(--color-warning-text)]">{labels.improvements}</span>{" "}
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
          {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {copied ? "Copied" : "Copy as Markdown"}
        </button>
        <button type="button" onClick={onClose} className="ui-flat-button px-3 py-1.5 text-xs">
          Done
        </button>
      </div>
    </Dialog>
  );
}
