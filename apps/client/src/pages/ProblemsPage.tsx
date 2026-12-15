import type { ProblemListItem, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { Download, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { DifficultyTag } from "../components/DifficultyTag.tsx";
import { ImportDialog } from "../components/ImportDialog.tsx";
import { Select } from "../components/Select.tsx";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import {
  type DifficultyFilter,
  isDifficultyFilter,
  useProblemFilters,
} from "../hooks/useProblemFilters.ts";
import { useProblems } from "../hooks/useProblems.ts";
import { useRoom } from "../hooks/useRoom.ts";
import { useSocket } from "../hooks/useSocket.ts";
import { orderByRoadmap, type RoadmapEntry, sortCategories } from "../lib/roadmapOrder.ts";

const DEBOUNCE_MS = 300;
const PHONE_QUERY = "(max-width: 639px)";

const DIFFICULTY_OPTIONS = [
  { value: "easy", label: "Easy" },
  { value: "medium", label: "Medium" },
  { value: "hard", label: "Hard" },
];

/**
 * Search matches the title or the category (substring, case ignored), or the roadmap
 * number when the query is a whole number (AC-L10).
 */
function matchesQuery(problem: ProblemListItem, number: number | null, query: string): boolean {
  const needle = query.toLowerCase();
  if (problem.title.toLowerCase().includes(needle)) return true;
  if (problem.category.toLowerCase().includes(needle)) return true;
  return /^\d+$/.test(query) && Number(query) === number;
}

function switchMessage(
  room: Pick<RoomState, "mode" | "interviewStartedAt" | "interviewEndedAt" | "interviewerEnabled">,
): string {
  const interview = room.mode === "interview";
  const lines = [
    interview
      ? "This resets the shared code and test cases for both of you."
      : "This resets the shared code, test cases and hints for both of you.",
  ];
  if (interview && room.interviewStartedAt && !room.interviewEndedAt)
    lines.push("The timer keeps running.");
  if (room.interviewerEnabled && (!interview || !room.interviewEndedAt))
    lines.push("The AI interviewer starts again on the new problem.");
  return lines.join(" ");
}

export function ProblemsPage() {
  const { roomCode } = useParams<{ roomCode: string }>();
  usePageTitle("Problems", roomCode);
  const navigate = useNavigate();
  const { socket, connected } = useSocket();
  const { state } = useRoom();
  const { problems, loading, error, reload } = useProblems();

  // Kept per room for the tab's session, so the list is filtered on the first render (AC-L12).
  const {
    filters,
    setQuery: setSearchQuery,
    setCategory: setStoredCategory,
    setDifficulty: setStoredDifficulty,
    clear: clearStoredFilters,
  } = useProblemFilters(roomCode ?? "");
  const searchQuery = filters.query;
  // A stored category can disappear after the last imported problem in it is removed.
  const categoryFilter =
    filters.category && problems.some((p) => p.category === filters.category)
      ? filters.category
      : "";
  useEffect(() => {
    if (!loading && !error && filters.category && !categoryFilter) setStoredCategory("");
  }, [loading, error, filters.category, categoryFilter, setStoredCategory]);
  const difficultyFilter = filters.difficulty;
  const [debouncedQuery, setDebouncedQuery] = useState(filters.query);
  const [pendingSelection, setPendingSelection] = useState<ProblemListItem | null>(null);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [phoneFiltersOpen, setPhoneFiltersOpen] = useState(false);
  const isPhone = useMediaQuery(PHONE_QUERY);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const retrying = useRef(false);
  useEffect(() => {
    if (loading || !retrying.current) return;
    retrying.current = false;
    (error ? retryButton : searchInputRef).current?.focus();
  }, [loading, error]);
  const phoneFiltersRef = useRef<HTMLDivElement>(null);
  // Set by the Filters button, so only a click that opens the panel moves focus into it.
  const focusPhoneFiltersRef = useRef(false);

  const currentUser = state.users.find((u) => u.id === state.currentUserId);
  const isCandidate = currentUser?.role === "candidate";
  const hasJoinedRoom = Boolean(state.currentUserId);
  const isJoiningRoom = connected && !hasJoinedRoom;
  const importDisabled = state.executionInProgress || state.isHintStreaming;
  const canChangeProblem = state.mode === "collaboration" || currentUser?.role === "interviewer";
  const canImport = state.isImportEnabled && canChangeProblem;
  const selectionDisabled = !socket || state.executionInProgress || !connected || !hasJoinedRoom;

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [searchQuery]);

  useEffect(() => {
    if (state.importStatus?.status === "saved") {
      setShowImportDialog(false);
    }
  }, [state.importStatus]);

  // A hidden Import dialog must not reopen by itself when the flag comes back.
  useEffect(() => {
    if (!canImport) setShowImportDialog(false);
  }, [canImport]);

  // Opening Filters moves focus to Category. The panel sits in the sticky bar, so it is
  // already in view and the focus move doesn't scroll the list (AC-L14).
  useEffect(() => {
    if (!phoneFiltersOpen || !focusPhoneFiltersRef.current) return;
    focusPhoneFiltersRef.current = false;
    phoneFiltersRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [phoneFiltersOpen]);

  const ordered = useMemo(() => orderByRoadmap(problems), [problems]);
  const categories = sortCategories([...new Set(problems.map((p) => p.category))]);
  const candidateLocked = isCandidate && state.mode === "interview";
  const pickedTitle = state.problemId
    ? state.currentProblem?.id === state.problemId
      ? state.currentProblem.title
      : (problems.find((p) => p.id === state.problemId)?.title ?? null)
    : null;

  const query = debouncedQuery.trim();
  const filtered = ordered.filter(({ problem: p, number }) => {
    if (categoryFilter && p.category !== categoryFilter) return false;
    if (difficultyFilter && p.difficulty !== difficultyFilter) return false;
    return !query || matchesQuery(p, number, query);
  });
  const activeFilterCount = (categoryFilter ? 1 : 0) + (difficultyFilter ? 1 : 0);
  const isFiltering = Boolean(query) || activeFilterCount > 0;

  // A filter change applies a search still waiting on its debounce, so the list and count
  // show everything entered so far.
  function flushSearch(): void {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setDebouncedQuery(searchQuery);
  }

  function setCategoryFilter(category: string): void {
    flushSearch();
    setStoredCategory(category);
  }

  function setDifficulty(difficulty: DifficultyFilter): void {
    flushSearch();
    setStoredDifficulty(difficulty);
  }

  function clearFilters(): void {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    clearStoredFilters();
    setDebouncedQuery("");
    // The Clear filters button unmounts itself, so focus goes back to the search.
    searchInputRef.current?.focus();
  }

  const groups: Array<{ name: string; entries: RoadmapEntry[] }> = [];
  for (const entry of filtered) {
    const last = groups[groups.length - 1];
    if (last && last.name === entry.group) last.entries.push(entry);
    else groups.push({ name: entry.group, entries: [entry] });
  }

  function emitSelection(problemId: string): void {
    socket?.emit(SocketEvents.PROBLEM_SELECT, { problemId });
    navigate(`/room/${roomCode}/session/solve`);
  }

  function handleSelect(problem: ProblemListItem): void {
    if (selectionDisabled) return;
    if (candidateLocked) return;
    if (problem.id === state.problemId) {
      navigate(`/room/${roomCode}/session/solve`);
      return;
    }

    if (state.problemId) {
      setPendingSelection(problem);
      return;
    }

    emitSelection(problem.id);
  }

  const handleImportProblem = useCallback(
    (leetcodeUrl: string) => {
      if (importDisabled || !hasJoinedRoom) return;
      socket?.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl });
    },
    [hasJoinedRoom, importDisabled, socket],
  );

  const categorySelect = (
    <Select
      ariaLabel="Category"
      value={categoryFilter}
      onChange={setCategoryFilter}
      placeholder="All categories"
      options={categories.map((cat) => ({ value: cat, label: cat }))}
      className="text-[1.1rem]"
      menuWidth="content"
    />
  );

  const difficultySelect = (
    <Select
      ariaLabel="Difficulty"
      value={difficultyFilter}
      onChange={(value) => {
        if (isDifficultyFilter(value)) setDifficulty(value);
      }}
      placeholder="All difficulties"
      options={DIFFICULTY_OPTIONS}
      className="text-[1.1rem]"
    />
  );

  const importButton = canImport ? (
    <button
      type="button"
      onClick={() => setShowImportDialog(true)}
      data-testid="open-import-dialog"
      disabled={importDisabled || !connected || !hasJoinedRoom}
      className="ui-ghost-button justify-self-start text-sm md:col-auto md:justify-self-end"
    >
      <Download size={14} />
      Import
    </button>
  ) : null;

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <p className="text-sm text-[var(--color-text-tertiary)]">Loading problems...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <p className="text-sm text-[var(--color-error-text)]" role="alert">
          {error}
        </p>
        <button
          ref={retryButton}
          type="button"
          className="ui-ghost-button ml-3 text-sm"
          onClick={() => {
            retrying.current = true;
            reload();
          }}
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col overflow-y-auto" data-testid="problems-page">
      <div className="px-6 pt-14 pb-4 md:px-12">
        <div className="flex items-baseline gap-3">
          <h1 className="text-2xl leading-none font-medium tracking-[-0.02em] text-[var(--color-text-primary)]">
            Problems
          </h1>
          <span
            role="status"
            aria-atomic="true"
            className="text-sm text-[var(--color-text-tertiary)]"
            data-testid="problem-count"
          >
            {isFiltering
              ? `${filtered.length} of ${problems.length}`
              : `${problems.length} ${problems.length === 1 ? "problem" : "problems"}`}
          </span>
        </div>
        {candidateLocked &&
          (pickedTitle !== null ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
              <p className="text-sm text-[var(--color-text-secondary)]">
                The interviewer picked <span>{pickedTitle}</span>.
              </p>
              <button
                type="button"
                onClick={() => navigate(`/room/${roomCode}/session/solve`)}
                className="ui-ghost-button text-sm"
              >
                Go to Solver
              </button>
            </div>
          ) : (
            <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
              The interviewer picks the problem. You'll move to it automatically.
            </p>
          ))}
        {isJoiningRoom && (
          <p
            className="mt-2 text-xs text-[var(--color-text-tertiary)]"
            data-testid="joining-room-message"
            role="status"
          >
            Joining room...
          </p>
        )}
      </div>

      <div
        className={`sticky top-0 z-10 grid border-b border-[var(--color-border-section)] gap-x-8 bg-[var(--color-bg-primary)] px-6 py-6 md:grid-cols-[minmax(0,1fr)_132px_176px_auto] md:items-end md:px-12 ${
          isPhone
            ? // No row gap here: the open panel carries its own top padding, so the bar
              // grows by exactly the panel's height.
              "grid-cols-[minmax(0,1fr)_auto] items-end"
            : "gap-y-4"
        }`}
        data-testid="problems-filter-bar"
      >
        <label className="relative block">
          <input
            ref={searchInputRef}
            type="text"
            aria-label="Search problems"
            placeholder="Search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="ui-line-control text-[1.1rem]"
          />
        </label>

        {isPhone ? (
          <button
            type="button"
            onClick={() => {
              focusPhoneFiltersRef.current = !phoneFiltersOpen;
              setPhoneFiltersOpen(!phoneFiltersOpen);
            }}
            aria-expanded={phoneFiltersOpen}
            aria-controls="problems-phone-filters"
            className="ui-ghost-button text-sm"
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            {activeFilterCount > 0 ? `Filters (${activeFilterCount})` : "Filters"}
          </button>
        ) : (
          <>
            {categorySelect}
            {difficultySelect}
            {importButton}
          </>
        )}

        {isPhone && phoneFiltersOpen && (
          // A whole-pixel height: the selects alone give a fractional one (55.39 px), and
          // the browser rounds the scroll anchoring shift to a whole pixel, which could
          // move the list 1 px more than the panel's height (AC-L14).
          <div
            id="problems-phone-filters"
            ref={phoneFiltersRef}
            className="col-span-2 grid min-h-14 grid-cols-2 gap-4 pt-4"
          >
            {categorySelect}
            {difficultySelect}
          </div>
        )}
      </div>

      {isPhone && (
        <div
          className="grid gap-4 border-b border-[var(--color-border-subtle)] px-6 pb-6"
          data-testid="problems-phone-filters"
        >
          {importButton}
        </div>
      )}

      <div className="min-h-0" data-testid="problems-list">
        <div role="status" aria-atomic="true" data-testid="problems-results-status">
          {filtered.length === 0 && (
            <p className="px-8 pt-8 text-center text-sm text-[var(--color-text-tertiary)]">
              {query ? `No matches for ‘${query}’` : "No problems match your filters."}
            </p>
          )}
        </div>
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-8 pt-3 pb-8">
            {isFiltering && (
              <button type="button" onClick={clearFilters} className="ui-ghost-button text-sm">
                Clear filters
              </button>
            )}
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.name} aria-label={group.name}>
              <h2 className="px-6 pt-6 pb-2 text-xs font-medium tracking-[0.08em] text-[var(--color-text-tertiary)] uppercase md:px-12">
                {group.name}
              </h2>
              <div className="divide-y divide-[var(--color-border-subtle)]">
                {group.entries.map(({ problem, number }, i) => {
                  const isCurrent = problem.id === state.problemId;
                  const currentTag = isCurrent && (
                    <span className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] px-1.5 text-xs text-[var(--color-text-secondary)]">
                      Current
                    </span>
                  );
                  // Below 640 px there is no category column, the title can take 2 lines and
                  // the difficulty sits under it, so the longest title fits at 375 px (AC-L8a).
                  const layout = isPhone
                    ? "min-h-12 grid-cols-[24px_minmax(0,1fr)] items-start gap-3 px-6 py-3"
                    : "h-12 grid-cols-[44px_minmax(0,2fr)_minmax(0,1fr)_72px] items-center gap-4 px-6 md:px-12";
                  return (
                    <button
                      type="button"
                      key={problem.id}
                      onClick={() => handleSelect(problem)}
                      data-testid={`problem-option-${problem.slug}`}
                      disabled={selectionDisabled || candidateLocked}
                      aria-current={isCurrent ? "true" : undefined}
                      style={{ ["--stagger-delay" as string]: `${Math.min(i * 50, 400)}ms` }}
                      className={`fade-up-in grid w-full ${layout} border-l-2 text-left transition-colors duration-[140ms] ease-in-out hover:bg-[var(--color-hover-overlay)] focus-visible:outline-offset-[-3px] disabled:opacity-40 ${
                        isCurrent
                          ? "border-l-[var(--color-accent)] bg-[var(--color-accent-subtle)]"
                          : "border-l-transparent"
                      }`}
                    >
                      <span className="text-sm text-[var(--color-text-tertiary)] tabular-nums">
                        {number}
                      </span>
                      {isPhone ? (
                        <span className="flex min-w-0 flex-col gap-1">
                          <span
                            title={problem.title}
                            className="line-clamp-2 text-base tracking-[-0.02em] text-[var(--color-text-primary)]"
                          >
                            {problem.title}
                          </span>
                          <span className="inline-flex items-center gap-3">
                            <DifficultyTag difficulty={problem.difficulty} />
                            {currentTag}
                          </span>
                        </span>
                      ) : (
                        <>
                          <span className="inline-flex min-w-0 items-center gap-2 overflow-hidden">
                            <span
                              title={problem.title}
                              className="truncate text-base tracking-[-0.02em] text-[var(--color-text-primary)]"
                            >
                              {problem.title}
                            </span>
                            {currentTag}
                          </span>
                          <span className="truncate text-sm text-[var(--color-text-tertiary)]">
                            {problem.category}
                          </span>
                          <DifficultyTag difficulty={problem.difficulty} className="justify-end" />
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>

      <ConfirmDialog
        isOpen={pendingSelection !== null}
        title={`Switch to ${pendingSelection?.title ?? "this problem"}?`}
        message={switchMessage(state)}
        confirmLabel="Switch problem"
        onCancel={() => setPendingSelection(null)}
        onConfirm={() => {
          if (!pendingSelection) return;
          if (selectionDisabled) {
            setPendingSelection(null);
            return;
          }
          emitSelection(pendingSelection.id);
          setPendingSelection(null);
        }}
      />

      <ImportDialog
        isOpen={canImport && showImportDialog}
        onClose={() => setShowImportDialog(false)}
        onSubmit={handleImportProblem}
        importStatus={state.importStatus}
        disabledReason={importDisabled ? "Import is unavailable while code is running." : null}
      />
    </div>
  );
}
