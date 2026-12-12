import {
  CheckCircle,
  Download,
  Eye,
  PanelBottomClose,
  PanelBottomOpen,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
} from "lucide-react";
import { useState } from "react";
import { getAriaKeyShortcuts, getShortcutLabels } from "../lib/shortcuts.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

interface SolverToolbarProps {
  onRun: () => void;
  onSubmit: () => void;
  onRevealSolution: () => void;
  onOpenImport: () => void;
  onToggleProblemPanel: () => void;
  onToggleResultsPanel: () => void;
  actionsDisabled: boolean;
  /** Run and Submit only; also off while the editor reset is pending. */
  executionDisabled: boolean;
  importDisabled: boolean;
  solutionAvailable: boolean;
  connected: boolean;
  canImport: boolean;
  canRevealSolution: boolean;
  problemCollapsed: boolean;
  resultsCollapsed: boolean;
  /** False in the phone layout, where Run and Submit sit in the bottom bar. */
  showExecution?: boolean;
  /** False in the phone layout, which shows 1 panel at a time. */
  showPanelToggles?: boolean;
}

export function SolverToolbar({
  onRun,
  onSubmit,
  onRevealSolution,
  onOpenImport,
  onToggleProblemPanel,
  onToggleResultsPanel,
  actionsDisabled,
  executionDisabled,
  importDisabled,
  solutionAvailable,
  connected,
  canImport,
  canRevealSolution,
  problemCollapsed,
  resultsCollapsed,
  showExecution = true,
  showPanelToggles = true,
}: SolverToolbarProps) {
  const [confirmingReveal, setConfirmingReveal] = useState(false);
  const problemLabel = problemCollapsed ? "Show problem panel" : "Hide problem panel";
  const resultsLabel = resultsCollapsed ? "Show results panel" : "Hide results panel";

  return (
    <div
      className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-border-subtle)] px-4 py-2"
      data-testid="editor-command-bar"
    >
      {showExecution && (
        <SolverRunButtons onRun={onRun} onSubmit={onSubmit} disabled={executionDisabled} />
      )}
      {canRevealSolution && (
        <button
          type="button"
          data-testid="reveal-solution-button"
          className="ui-ghost-button px-0 py-1.5 text-xs"
          onClick={() => setConfirmingReveal(true)}
          disabled={actionsDisabled || !solutionAvailable}
          title={!solutionAvailable ? "No solution available for imported problems." : undefined}
        >
          <Eye size={12} aria-hidden="true" />
          Show solution
        </button>
      )}
      {canImport && (
        <button
          type="button"
          data-testid="solver-import-button"
          className="ui-ghost-button px-0 py-1.5 text-xs"
          onClick={onOpenImport}
          disabled={importDisabled || !connected}
        >
          <Download size={12} aria-hidden="true" />
          Import
        </button>
      )}

      {showPanelToggles && (
        <>
          <div className="flex-1" />

          <button
            type="button"
            onClick={onToggleProblemPanel}
            data-testid="toggle-problem-panel"
            className="text-[var(--color-text-tertiary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
            title={problemLabel}
            aria-label={problemLabel}
          >
            {problemCollapsed ? (
              <PanelLeftOpen size={14} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={14} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={onToggleResultsPanel}
            data-testid="toggle-results-panel"
            className="text-[var(--color-text-tertiary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
            title={resultsLabel}
            aria-label={resultsLabel}
          >
            {resultsCollapsed ? (
              <PanelBottomOpen size={14} aria-hidden="true" />
            ) : (
              <PanelBottomClose size={14} aria-hidden="true" />
            )}
          </button>
        </>
      )}
      <ConfirmDialog
        isOpen={confirmingReveal}
        title="Show the solution to the candidate?"
        message="This can't be undone."
        confirmLabel="Show solution"
        onConfirm={() => {
          setConfirmingReveal(false);
          onRevealSolution();
        }}
        onCancel={() => setConfirmingReveal(false)}
      />
    </div>
  );
}

interface SolverRunButtonsProps {
  onRun: () => void;
  onSubmit: () => void;
  disabled: boolean;
}

/** Run and Submit: in the toolbar at 768px and wider, in the bottom bar below that. */
export function SolverRunButtons({ onRun, onSubmit, disabled }: SolverRunButtonsProps) {
  const shortcuts = getShortcutLabels();
  const ariaShortcuts = getAriaKeyShortcuts();

  return (
    <>
      <button
        type="button"
        data-testid="run-code-button"
        className="ui-ghost-button px-0 py-1.5 text-xs"
        onClick={onRun}
        disabled={disabled}
        title={`Run the visible tests (${shortcuts.run})`}
        aria-keyshortcuts={ariaShortcuts.run}
      >
        <Play size={12} aria-hidden="true" />
        Run
      </button>
      <button
        type="button"
        data-testid="submit-code-button"
        className="ui-flat-button px-3 py-1.5 text-xs"
        onClick={onSubmit}
        disabled={disabled}
        title={`Submit against all tests (${shortcuts.submit})`}
        aria-keyshortcuts={ariaShortcuts.submit}
      >
        <CheckCircle size={12} aria-hidden="true" />
        Submit
      </button>
    </>
  );
}
