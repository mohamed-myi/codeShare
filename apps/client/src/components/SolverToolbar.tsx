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
}: SolverToolbarProps) {
  const [confirmingReveal, setConfirmingReveal] = useState(false);
  const shortcuts = getShortcutLabels();
  const ariaShortcuts = getAriaKeyShortcuts();

  return (
    <div
      className="flex h-12 shrink-0 items-center gap-4 border-b border-[var(--color-border-subtle)] px-4"
      data-testid="editor-command-bar"
    >
      <button
        type="button"
        data-testid="run-code-button"
        className="ui-ghost-button px-0 py-1.5 text-xs"
        onClick={onRun}
        disabled={executionDisabled}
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
        disabled={executionDisabled}
        title={`Submit against all tests (${shortcuts.submit})`}
        aria-keyshortcuts={ariaShortcuts.submit}
      >
        <CheckCircle size={12} aria-hidden="true" />
        Submit
      </button>
      {canRevealSolution && (
        <button
          type="button"
          data-testid="reveal-solution-button"
          className="ui-ghost-button px-0 py-1.5 text-xs"
          onClick={() => setConfirmingReveal(true)}
          disabled={actionsDisabled || !solutionAvailable}
          title={!solutionAvailable ? "No solution available for imported problems." : undefined}
        >
          <Eye size={12} />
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
          <Download size={12} />
          Import
        </button>
      )}

      <div className="flex-1" />

      <button
        type="button"
        onClick={onToggleProblemPanel}
        data-testid="toggle-problem-panel"
        className="text-[var(--color-text-tertiary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
        title={problemCollapsed ? "Show problem panel" : "Hide problem panel"}
      >
        {problemCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
      </button>
      <button
        type="button"
        onClick={onToggleResultsPanel}
        data-testid="toggle-results-panel"
        className="text-[var(--color-text-tertiary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]"
        title={resultsCollapsed ? "Show results panel" : "Hide results panel"}
      >
        {resultsCollapsed ? <PanelBottomOpen size={14} /> : <PanelBottomClose size={14} />}
      </button>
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
