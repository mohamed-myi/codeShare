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
  return (
    <div className="flex min-h-11 shrink-0 items-center border-b border-[var(--color-border-subtle)] px-2">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          data-testid={`results-tab-${tab.key}`}
          onClick={() => onTabChange(tab.key)}
          className={`flex items-center gap-1.5 px-3 py-3 text-xs transition-colors duration-[140ms] ease-in-out ${
            activeTab === tab.key
              ? "border-b border-b-white/70 text-[var(--color-text-primary)]"
              : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
          }`}
        >
          {tab.label}
          {tab.key === "interviewer" && interviewerUnread > 0 && activeTab !== "interviewer" ? (
            <span
              data-testid="interviewer-unread-badge"
              className="rounded-full bg-[var(--color-info-subtle)] px-1.5 text-[10px] text-[var(--color-info-text)]"
            >
              {interviewerUnread}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
