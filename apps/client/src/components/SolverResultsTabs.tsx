import { type KeyboardEvent, useRef } from "react";

import { unreadName } from "../lib/interviewerUnread.ts";

type ResultsTab = "testcases" | "results" | "interviewer";

interface SolverResultsTabsProps {
  activeTab: ResultsTab;
  onTabChange: (tab: ResultsTab) => void;
  interviewerUnread?: number;
  /** False when the AI chat has its own column instead of a tab. */
  showInterviewerTab?: boolean;
}

const TABS: Array<{ key: ResultsTab; label: string }> = [
  { key: "testcases", label: "Test Cases" },
  { key: "results", label: "Results" },
  { key: "interviewer", label: "AI interviewer" },
];

export function SolverResultsTabs({
  activeTab,
  onTabChange,
  interviewerUnread = 0,
  showInterviewerTab = true,
}: SolverResultsTabsProps) {
  const tabs = showInterviewerTab ? TABS : TABS.filter((tab) => tab.key !== "interviewer");
  const tabRefs = useRef(new Map<ResultsTab, HTMLButtonElement>());

  // AC-F34: ArrowLeft/ArrowRight move focus and selection, wrapping at both ends.
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let step = 0;
    if (event.key === "ArrowRight") step = 1;
    else if (event.key === "ArrowLeft") step = -1;
    else return;
    event.preventDefault();
    const next = tabs[(index + step + tabs.length) % tabs.length];
    tabRefs.current.get(next.key)?.focus();
    onTabChange(next.key);
  }

  return (
    <div
      role="tablist"
      aria-label="Results panel"
      className="flex min-h-11 shrink-0 items-center border-b border-[var(--color-border-subtle)] px-2"
    >
      {tabs.map((tab, index) => {
        const selected = activeTab === tab.key;
        return (
          <button
            key={tab.key}
            ref={(node) => {
              if (node) tabRefs.current.set(tab.key, node);
              else tabRefs.current.delete(tab.key);
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={
              tab.key === "interviewer" && !selected ? unreadName(interviewerUnread) : undefined
            }
            tabIndex={selected ? 0 : -1}
            data-testid={`results-tab-${tab.key}`}
            onClick={() => onTabChange(tab.key)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={`flex items-center gap-1.5 px-3 py-3 text-xs transition-colors duration-[140ms] ease-in-out ${
              selected
                ? "border-b border-b-[var(--color-text-secondary)] text-[var(--color-text-primary)]"
                : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
            }`}
          >
            {tab.label}
            {tab.key === "interviewer" && interviewerUnread > 0 && !selected ? (
              <span
                aria-hidden="true"
                data-testid="interviewer-unread-badge"
                className="rounded-full bg-[var(--color-info-subtle)] px-1.5 text-[10px] text-[var(--color-info-text)]"
              >
                {interviewerUnread}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
