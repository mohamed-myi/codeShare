import { type KeyboardEvent, useRef } from "react";

export type SolverPanel = "problem" | "code" | "results";

export const SOLVER_PANELS: Array<{ key: SolverPanel; label: string }> = [
  { key: "problem", label: "Problem" },
  { key: "code", label: "Code" },
  { key: "results", label: "Results" },
];

interface SolverPanelTabsProps {
  activePanel: SolverPanel;
  onPanelChange: (panel: SolverPanel) => void;
  /** Id prefix shared with the tab panels, for `aria-controls`. */
  idPrefix: string;
}

/** AC-F5: below 768px the Solver shows 1 panel at a time, picked with these tabs. */
export function SolverPanelTabs({ activePanel, onPanelChange, idPrefix }: SolverPanelTabsProps) {
  const tabRefs = useRef(new Map<SolverPanel, HTMLButtonElement>());

  // ArrowLeft/ArrowRight move focus and selection, wrapping at both ends.
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let step = 0;
    if (event.key === "ArrowRight") step = 1;
    else if (event.key === "ArrowLeft") step = -1;
    else return;
    event.preventDefault();
    const next = SOLVER_PANELS[(index + step + SOLVER_PANELS.length) % SOLVER_PANELS.length];
    if (!next) return;
    tabRefs.current.get(next.key)?.focus();
    onPanelChange(next.key);
  }

  return (
    <div
      role="tablist"
      aria-label="Solver panels"
      className="flex min-h-11 shrink-0 items-center border-b border-[var(--color-border-section)] px-2"
    >
      {SOLVER_PANELS.map((panel, index) => {
        const selected = activePanel === panel.key;
        return (
          <button
            key={panel.key}
            ref={(node) => {
              if (node) tabRefs.current.set(panel.key, node);
              else tabRefs.current.delete(panel.key);
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${panel.key}`}
            aria-controls={`${idPrefix}-panel-${panel.key}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            data-testid={`solver-panel-tab-${panel.key}`}
            onClick={() => onPanelChange(panel.key)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={`flex-1 px-3 py-3 text-xs transition-colors duration-[140ms] ease-in-out ${
              selected
                ? "border-b border-b-[var(--color-text-secondary)] text-[var(--color-text-primary)]"
                : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
            }`}
          >
            {panel.label}
          </button>
        );
      })}
    </div>
  );
}
