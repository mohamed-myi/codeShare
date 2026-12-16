import type { CustomTestCase } from "@codeshare/shared";
import { ROOM_LIMITS, SocketEvents } from "@codeshare/shared";
import { MessageSquare } from "lucide-react";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  Group,
  Panel,
  type PanelImperativeHandle,
  type PanelSize,
  Separator,
} from "react-resizable-panels";
import { useParams } from "react-router-dom";
import { CodeEditor } from "../components/CodeEditor.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { EditorResetNotice } from "../components/EditorResetNotice.tsx";
import { ImportDialog } from "../components/ImportDialog.tsx";
import { InterviewerPanel } from "../components/InterviewerPanel.tsx";
import { PanelErrorBoundary } from "../components/PanelErrorBoundary.tsx";
import { ProblemPanel } from "../components/ProblemPanel.tsx";
import { ResultsPanel } from "../components/ResultsPanel.tsx";
import { ScorecardModal } from "../components/ScorecardModal.tsx";
import { type SolverPanel, SolverPanelTabs } from "../components/SolverPanelTabs.tsx";
import { SolverResultsTabs } from "../components/SolverResultsTabs.tsx";
import { SolverRunButtons, SolverToolbar } from "../components/SolverToolbar.tsx";
import {
  SHORTCUTS_OFF_ATTRIBUTE,
  type TestCaseDraft,
  TestCasePanel,
} from "../components/TestCasePanel.tsx";
import { useHints } from "../hooks/useHints.ts";
import { useInterviewer } from "../hooks/useInterviewer.ts";
import { useLayoutState } from "../hooks/useLayoutState.ts";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { useRoom } from "../hooks/useRoom.ts";
import { useSocket } from "../hooks/useSocket.ts";
import { unreadName } from "../lib/interviewerUnread.ts";
import { matchShortcut } from "../lib/shortcuts.ts";
import { SolverVoice } from "../voice/SolverVoice.tsx";

/** At this width and wider, the AI chat of an interview room gets its own column. */
const CHAT_COLUMN_QUERY = "(min-width: 768px)";
/** AC-F5: below 768px the Solver shows 1 panel at a time. */
// The exact opposite of CHAT_COLUMN_QUERY, so fractional widths such as 767.5px match 1 of them
// (AC-NE1). Not range syntax: Safari before 16.4 treats that as never matching.
const PHONE_QUERY = "not all and (min-width: 768px)";
/** A shortcut send unlocks after this long even if the server never answers. */
const SHORTCUT_PENDING_MS = 3000;
/** Read by NoticeStack to raise the notice overlay above the phone action bar. */
const NOTICE_OFFSET_PROPERTY = "--notice-bottom-offset";
/**
 * Panel sizes. react-resizable-panels 4 reads a number as pixels, so these are percent strings
 * of the Solver width (problem, right column) or of the right column height (editor, results).
 */
const PANEL_SIZES = {
  problem: { defaultSize: "40%", minSize: "20%" },
  rightColumn: { defaultSize: "60%", minSize: "30%" },
  editor: { defaultSize: "65%", minSize: "25%" },
  results: { defaultSize: "35%", minSize: "15%" },
  collapsed: "0%",
} as const;
/** A collapsible panel below this percentage is collapsed; its minimum is far above it. */
const COLLAPSED_BELOW_PERCENT = 1;

/**
 * Follows a collapsible panel through every size change, also the ones the library makes by
 * itself (Home, End, a double click, a drag), so its toggle label always matches (AC-M6a).
 * `open` gives a collapsed panel its last open size, or its default size (AC-M6b).
 */
function useCollapsiblePanel(defaultSize: string) {
  const ref = useRef<PanelImperativeHandle>(null);
  const [collapsed, setCollapsed] = useState(false);
  const lastOpenSize = useRef<string | null>(null);

  const onResize = useCallback((size: PanelSize) => {
    const isCollapsed = size.asPercentage < COLLAPSED_BELOW_PERCENT;
    if (!isCollapsed) lastOpenSize.current = `${size.asPercentage}%`;
    setCollapsed(isCollapsed);
  }, []);

  const open = useCallback(() => {
    const panel = ref.current;
    if (!panel?.isCollapsed()) return;
    panel.resize(lastOpenSize.current ?? defaultSize);
  }, [defaultSize]);

  const toggle = useCallback(() => {
    const panel = ref.current;
    if (!panel) return;
    if (panel.isCollapsed()) open();
    else panel.collapse();
  }, [open]);

  return { ref, collapsed, onResize, open, toggle };
}

export function SolverPage() {
  const { state, dispatch } = useRoom();
  const { roomCode } = useParams<{ roomCode: string }>();
  usePageTitle(state.currentProblem?.title ?? "Solver", roomCode);
  const { socket, connected } = useSocket();
  const { requestHint, approveHint, denyHint } = useHints();
  const interviewer = useInterviewer();
  const viewScorecardRef = useRef<HTMLButtonElement>(null);
  const layout = useLayoutState();
  const [showImportDialog, setShowImportDialog] = useState(false);
  const isWide = useMediaQuery(CHAT_COLUMN_QUERY);
  // False where matchMedia is unavailable, so that falls back to the side-by-side layout.
  const isPhone = useMediaQuery(PHONE_QUERY);
  // AC-F48: the results start collapsed on narrow screens, whatever the saved layout says.
  const [phonePanel, setPhonePanel] = useState<SolverPanel>("problem");
  const phoneIdPrefix = useId();
  const [confirmingReveal, setConfirmingReveal] = useState(false);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const [confirmingStart, setConfirmingStart] = useState(false);
  const [confirmingTurnOff, setConfirmingTurnOff] = useState(false);
  // Lives here, so the chat keeps it when it remounts across the 768px line.
  const [chatDraft, setChatDraft] = useState("");
  // AC-M7b, AC-XE5a, AC-XE5b: the Add Test Case values outlive the tab, the 768px line and a
  // resent problem. They belong to 1 problem, so a different problem starts with an empty form.
  const [testCaseDraft, setTestCaseDraft] = useState<{
    problemId: string | null;
    values: TestCaseDraft;
  }>({ problemId: null, values: {} });
  // Cleared, not only hidden, so loading the earlier problem again doesn't bring its values back.
  if (testCaseDraft.problemId !== state.problemId) {
    setTestCaseDraft({ problemId: state.problemId, values: {} });
  }
  // What Retry repeats: this person's last action, or the run that someone else started.
  const [lastExecutionType, setLastExecutionType] = useState<"run" | "submit">("run");
  // Blocks a second shortcut send before the server locks the buttons.
  const shortcutPendingRef = useRef(false);
  const shortcutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const problemPanel = useCollapsiblePanel(PANEL_SIZES.problem.defaultSize);
  const resultsPanel = useCollapsiblePanel(PANEL_SIZES.results.defaultSize);
  const openResultsPanel = resultsPanel.open;

  const currentUser = state.users.find((u) => u.id === state.currentUserId);
  const isCandidate = currentUser?.role === "candidate";
  const isInterviewerRole = currentUser?.role === "interviewer";
  const importDisabled = state.executionInProgress || state.isHintStreaming;
  const editorReadOnly = !state.problemId || !connected;
  const actionsDisabled = state.executionInProgress || !state.problemId || !connected;
  // The server rejects runs until the editor holds the current problem's code.
  const executionDisabled = actionsDisabled || state.isEditorResetPending;
  const canRevealSolution = state.mode === "interview" && currentUser?.role === "interviewer";
  const canChangeProblem = state.mode === "collaboration" || currentUser?.role === "interviewer";
  const canImport = state.isImportEnabled && canChangeProblem;
  // Same rule as selecting a problem.
  const canResetEditor = canChangeProblem;
  const canControlInterviewer =
    state.mode === "collaboration" || currentUser?.role === "interviewer";
  // In interview rooms at 768px and wider the chat sits next to the results; below that it's a tab.
  const hasChatColumn = state.mode === "interview" && isWide;
  const activeTab =
    hasChatColumn && layout.state.activeResultsTab === "interviewer"
      ? "results"
      : layout.state.activeResultsTab;
  const solutionAvailable = state.currentProblem?.hasSolution === true;
  // The confirms keep the guards of the buttons that open them.
  const revealAllowed = !actionsDisabled && solutionAvailable && !state.isSolutionShown;
  const endAllowed =
    connected &&
    interviewer.enabled &&
    !interviewer.scorecardPending &&
    interviewer.phase !== "wrapped" &&
    canControlInterviewer;
  // AC-M17c: after the end, the AI interviewer can't start again in an interview room.
  const isInterviewEnded = state.mode === "interview" && (state.interviewEndedAt ?? null) !== null;
  const startAllowed =
    connected && !interviewer.enabled && !isInterviewEnded && canControlInterviewer;
  const turnOffAllowed =
    connected && interviewer.enabled && !interviewer.scorecardPending && canControlInterviewer;
  const problemEmptyMessage =
    isCandidate && state.mode === "interview"
      ? "Waiting for the interviewer to select a problem."
      : "Select a problem to begin.";

  useEffect(() => {
    if (state.importStatus?.status === "saved") {
      setShowImportDialog(false);
    }
  }, [state.importStatus]);

  // A hidden Import dialog must not reopen by itself when the flag comes back.
  useEffect(() => {
    if (!canImport) setShowImportDialog(false);
  }, [canImport]);

  // Close a confirm whose action became unavailable, so it doesn't reopen later by itself.
  useEffect(() => {
    if (confirmingReveal && !revealAllowed) setConfirmingReveal(false);
  }, [confirmingReveal, revealAllowed]);

  useEffect(() => {
    if (confirmingEnd && !endAllowed) setConfirmingEnd(false);
  }, [confirmingEnd, endAllowed]);

  useEffect(() => {
    if (confirmingStart && !startAllowed) setConfirmingStart(false);
  }, [confirmingStart, startAllowed]);

  useEffect(() => {
    if (confirmingTurnOff && !turnOffAllowed) setConfirmingTurnOff(false);
  }, [confirmingTurnOff, turnOffAllowed]);

  // Covers a run someone else started, and a join during a run.
  useEffect(() => {
    if (state.executionStartedBy) setLastExecutionType(state.executionStartedBy.executionType);
  }, [state.executionStartedBy]);

  /** Brings Results forward, and opens the Results panel if it is collapsed. */
  const revealResults = useCallback(() => {
    openResultsPanel();
    layout.setActiveResultsTab("results");
    setPhonePanel("results");
  }, [layout.setActiveResultsTab, openResultsPanel]);

  // Auto-switch to results tab when execution starts
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on a run starting
  useEffect(() => {
    if (!state.executionInProgress) return;
    if (hasChatColumn) {
      // The chat column is inside the Results panel and must stay visible during a run.
      revealResults();
    } else {
      layout.setActiveResultsTab("results");
      setPhonePanel("results");
    }
  }, [state.executionInProgress, layout.setActiveResultsTab]);

  // AC-M9a: below 768px the hint shows in the Problem tab, so a hint that is delivered or starts
  // streaming brings it forward. The count never moves on room state (AC-M9b, R-13).
  const hintShownCount = useRef(state.hintShownCount);
  useEffect(() => {
    if (state.hintShownCount === hintShownCount.current) return;
    hintShownCount.current = state.hintShownCount;
    setPhonePanel("problem");
  }, [state.hintShownCount]);

  const approveButton = useRef<HTMLButtonElement>(null);
  const { open: openProblem, collapsed: problemCollapsed } = problemPanel;
  useLayoutEffect(() => {
    if (!state.reviewHintId || state.reviewHintId !== state.pendingHintRequest?.requestId) return;
    if (isPhone && phonePanel !== "problem") {
      setPhonePanel("problem");
      return;
    }
    if (!isPhone && problemCollapsed) {
      openProblem();
      return;
    }
    if (!state.currentProblem || !approveButton.current) return;
    approveButton.current.focus();
    dispatch({ type: "HINT_REVIEW_FOCUSED" });
  }, [
    state.reviewHintId,
    state.pendingHintRequest,
    state.currentProblem,
    isPhone,
    phonePanel,
    problemCollapsed,
    openProblem,
    dispatch,
  ]);

  // The reveal button becomes disabled after a live reveal. Only move focus if that
  // control was in use. Hydration of an already shown solution must not take focus.
  const revealButton = useRef<HTMLButtonElement>(null);
  const solutionHeading = useRef<HTMLHeadingElement>(null);
  const revealRequested = useRef(false);
  useLayoutEffect(() => {
    if (!canRevealSolution || !state.solution) return;
    const active = document.activeElement;
    if (active !== revealButton.current && !(active === document.body && revealRequested.current))
      return;
    revealRequested.current = true;
    if (isPhone && phonePanel !== "problem") {
      setPhonePanel("problem");
      return;
    }
    if (!isPhone && problemCollapsed) {
      openProblem();
      return;
    }
    solutionHeading.current?.focus();
    revealRequested.current = false;
  }, [canRevealSolution, state.solution, isPhone, phonePanel, problemCollapsed, openProblem]);

  // AC-M9c: outside the tab panels and mounted in every layout, so a live hint is announced once
  // whichever tab shows. Only a live hint:done fills it, never room state (R-13, R-22).
  const hintAnnouncement = (
    <div aria-live="polite" className="sr-only" data-testid="hint-announcement">
      {state.announcedHint
        ? `Hint ${state.announcedHint.number}: ${state.announcedHint.text}`
        : null}
    </div>
  );

  // AC-D1: raise the notice overlay above the phone action bar while it shows. A layout effect,
  // so the offset is set before the first paint and a notice never covers Run (AC-L45).
  const actionBarRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = actionBarRef.current;
    if (!isPhone || !bar) return;
    const root = document.documentElement;
    const update = () => {
      root.style.setProperty(NOTICE_OFFSET_PROPERTY, `${bar.getBoundingClientRect().height}px`);
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(NOTICE_OFFSET_PROPERTY);
      if (root.getAttribute("style") === "") root.removeAttribute("style");
    };
  }, [isPhone]);

  // A runner error is only shown in Results, so it must be visible.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on the error appearing
  useEffect(() => {
    if (state.isRunnerUnavailable) revealResults();
  }, [state.isRunnerUnavailable]);

  // Surface the interviewer conversation only on the off->on transition;
  // remounting with an already-enabled agent must not steal the active tab.
  const handledStarts = useRef(state.interviewerStartCount);
  useEffect(() => {
    const cameOnline = state.interviewerStartCount !== handledStarts.current;
    handledStarts.current = state.interviewerStartCount;
    // With a chat column, the "interviewer" tab would show as Results and move off Test Cases.
    if (cameOnline && !hasChatColumn) {
      layout.setActiveResultsTab("interviewer");
    }
  }, [state.interviewerStartCount, hasChatColumn, layout.setActiveResultsTab]);

  const handleRun = useCallback(() => {
    revealResults();
    setLastExecutionType("run");
    socket?.emit(SocketEvents.CODE_RUN);
  }, [socket, revealResults]);

  const handleSubmit = useCallback(() => {
    revealResults();
    setLastExecutionType("submit");
    socket?.emit(SocketEvents.CODE_SUBMIT);
  }, [socket, revealResults]);

  const clearShortcutPending = useCallback(() => {
    shortcutPendingRef.current = false;
    if (shortcutTimerRef.current) {
      clearTimeout(shortcutTimerRef.current);
      shortcutTimerRef.current = null;
    }
  }, []);

  // Any answer from the server unlocks the shortcut, so a rejected send never locks it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run on each server answer
  useEffect(() => {
    clearShortcutPending();
  }, [state.executionInProgress, state.lastError, state.isRunnerUnavailable, clearShortcutPending]);

  useEffect(() => clearShortcutPending, [clearShortcutPending]);

  const markShortcutPending = useCallback(() => {
    shortcutPendingRef.current = true;
    if (shortcutTimerRef.current) clearTimeout(shortcutTimerRef.current);
    shortcutTimerRef.current = setTimeout(clearShortcutPending, SHORTCUT_PENDING_MS);
  }, [clearShortcutPending]);

  // AC-F38: the shortcuts follow the same rule as the Run and Submit buttons.
  const handleShortcutRun = useCallback(() => {
    if (executionDisabled || shortcutPendingRef.current) return;
    markShortcutPending();
    handleRun();
  }, [executionDisabled, handleRun, markShortcutPending]);

  const handleShortcutSubmit = useCallback(() => {
    if (executionDisabled || shortcutPendingRef.current) return;
    markShortcutPending();
    handleSubmit();
  }, [executionDisabled, handleSubmit, markShortcutPending]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      // Something closer to the key, such as the chat input sending on Enter, handled it.
      if (event.defaultPrevented) return;
      const action = matchShortcut(event);
      if (!action) return;
      // AC-M7a: inside the Add Test Case form the shortcuts do nothing, and the browser doesn't
      // submit the form either.
      if (
        event.target instanceof Element &&
        event.target.closest(`[${SHORTCUTS_OFF_ATTRIBUTE}='off']`)
      ) {
        event.preventDefault();
        return;
      }
      // A dialog on top owns the keyboard, even when focus has fallen to the body.
      if (event.target instanceof Element && event.target.closest("[role='dialog']")) return;
      if (document.querySelector("[aria-modal='true']")) return;
      // Stops a focused button from also treating the Enter as a click.
      event.preventDefault();
      // A held key repeats; only the first press sends.
      if (event.repeat) return;
      if (action === "run") handleShortcutRun();
      else handleShortcutSubmit();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleShortcutRun, handleShortcutSubmit]);

  const handleResetEditor = useCallback(() => {
    socket?.emit(SocketEvents.EDITOR_RESET);
  }, [socket]);

  const handleTestCaseDraftChange = useCallback(
    (values: TestCaseDraft) => setTestCaseDraft({ problemId: state.problemId, values }),
    [state.problemId],
  );

  const handleAddTestCase = useCallback(
    (testCase: CustomTestCase) => {
      socket?.emit(SocketEvents.TESTCASE_ADD, testCase);
    },
    [socket],
  );

  const handleRequestHint = useCallback(() => {
    if (state.executionInProgress) return;
    requestHint();
  }, [requestHint, state.executionInProgress]);

  const handleRevealSolution = useCallback(() => {
    socket?.emit(SocketEvents.SOLUTION_REVEAL);
  }, [socket]);

  const handleImportProblem = useCallback(
    (leetcodeUrl: string) => {
      if (importDisabled) return;
      socket?.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl });
    },
    [importDisabled, socket],
  );

  // Picking a results tab also brings the Results panel to the front in the phone layout.
  const handleResultsTabChange = useCallback(
    (tab: Parameters<typeof layout.setActiveResultsTab>[0]) => {
      layout.setActiveResultsTab(tab);
      setPhonePanel("results");
    },
    [layout.setActiveResultsTab],
  );

  // The original trigger may unmount if a confirm stays open across a breakpoint.
  const confirmedToggle = useRef<boolean | null>(null);
  function confirmToggle(enabled: boolean) {
    confirmedToggle.current = enabled;
    if (!hasChatColumn) handleResultsTabChange("interviewer");
    interviewer.toggleInterviewer(enabled);
  }
  useEffect(() => {
    if (!connected || interviewer.error || confirmedToggle.current === interviewer.enabled) {
      confirmedToggle.current = null;
    }
  }, [connected, interviewer.enabled, interviewer.error]);

  const interviewerPanel = (
    <InterviewerPanel
      enabled={interviewer.enabled}
      focusAfterToggle={confirmedToggle.current === interviewer.enabled}
      phase={interviewer.phase}
      transcript={interviewer.transcript}
      problemId={state.problemId}
      viewerRole={
        state.mode === "collaboration" ? "peer" : isInterviewerRole ? "interviewer" : "candidate"
      }
      error={interviewer.error}
      scorecardPending={interviewer.scorecardPending}
      hasScorecard={interviewer.hasScorecard}
      viewScorecardRef={isPhone || !resultsPanel.collapsed ? viewScorecardRef : undefined}
      onViewScorecard={interviewer.viewScorecard}
      connected={connected}
      canToggle={canControlInterviewer}
      isInterviewEnded={isInterviewEnded}
      onRequestStart={() => setConfirmingStart(true)}
      onRequestTurnOff={() => setConfirmingTurnOff(true)}
      onSendMessage={interviewer.sendMessage}
      onRequestEnd={() => setConfirmingEnd(true)}
      onSeen={interviewer.markRead}
      draft={chatDraft}
      onDraftChange={setChatDraft}
    />
  );

  const problemContent = (
    <PanelErrorBoundary name="Problem">
      <div className="flex h-full flex-col overflow-y-auto">
        <ProblemPanel
          problem={state.currentProblem}
          visibleTestCases={state.visibleTestCases}
          parameterNames={state.parameterNames}
          emptyMessage={problemEmptyMessage}
          hint={
            state.problemId
              ? {
                  hintsUsed: state.hintsUsed,
                  hintLimit: state.hintLimit,
                  pendingHintRequest: state.pendingHintRequest,
                  hintDeadline: state.hintDeadline,
                  approveButton,
                  isHintStreaming: state.isHintStreaming,
                  executionInProgress: state.executionInProgress,
                  hintTexts: state.hintTexts,
                  streamingHintText: state.streamingHintText,
                  currentUserId: state.currentUserId,
                  mode: state.mode,
                  onRequestHint: handleRequestHint,
                  onApproveHint: approveHint,
                  onDenyHint: denyHint,
                }
              : undefined
          }
        />
        {state.solution && (
          <section
            className="border-t border-[var(--color-border-subtle)] px-6 py-5"
            data-testid="solution-panel"
          >
            <h2
              ref={solutionHeading}
              tabIndex={-1}
              className="text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]"
            >
              Solution
            </h2>
            <div className="mt-3 whitespace-pre-wrap border-l border-[var(--color-border-subtle)] pl-4 font-mono text-sm leading-6 text-[var(--color-text-secondary)]">
              {state.solution}
            </div>
          </section>
        )}
      </div>
    </PanelErrorBoundary>
  );

  const toolbar = (
    <SolverToolbar
      onRun={handleRun}
      onSubmit={handleSubmit}
      onRequestReveal={() => setConfirmingReveal(true)}
      revealButton={revealButton}
      onOpenImport={() => setShowImportDialog(true)}
      onToggleProblemPanel={problemPanel.toggle}
      onToggleResultsPanel={resultsPanel.toggle}
      actionsDisabled={actionsDisabled}
      executionDisabled={executionDisabled}
      importDisabled={importDisabled}
      solutionAvailable={solutionAvailable}
      isSolutionShown={state.isSolutionShown}
      connected={connected}
      canImport={canImport}
      canRevealSolution={canRevealSolution}
      problemCollapsed={problemPanel.collapsed}
      resultsCollapsed={resultsPanel.collapsed}
      showExecution={!isPhone}
      showPanelToggles={!isPhone}
    />
  );

  const editorContent = (
    <>
      {state.isEditorResetPending && (
        <EditorResetNotice
          canReset={canResetEditor}
          resetDisabled={!connected}
          onReset={handleResetEditor}
        />
      )}
      <PanelErrorBoundary name="Editor">
        <div className="flex-1 overflow-hidden">
          <CodeEditor
            readOnly={editorReadOnly}
            connected={connected}
            onRun={handleShortcutRun}
            onSubmit={handleShortcutSubmit}
          />
        </div>
      </PanelErrorBoundary>
    </>
  );

  // The chat marks messages read when it mounts, so it stays unmounted while hidden.
  const resultsVisible = !isPhone || phonePanel === "results";

  const resultsContent = (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <SolverResultsTabs
          activeTab={activeTab}
          onTabChange={handleResultsTabChange}
          interviewerUnread={interviewer.unread}
          showInterviewerTab={!hasChatColumn}
        >
          <PanelErrorBoundary name="Results">
            {activeTab === "testcases" ? (
              <TestCasePanel
                testCases={state.visibleTestCases}
                customTestCases={state.customTestCases}
                parameterNames={state.parameterNames}
                onAddTestCase={handleAddTestCase}
                canAddMore={state.customTestCases.length < ROOM_LIMITS.MAX_CUSTOM_TEST_CASES}
                draft={testCaseDraft.problemId === state.problemId ? testCaseDraft.values : {}}
                onDraftChange={handleTestCaseDraftChange}
              />
            ) : activeTab === "results" ? (
              <ResultsPanel
                executionResult={state.executionResult}
                executionInProgress={state.executionInProgress}
                executionStartedBy={state.executionStartedBy}
                runError={state.runError}
                isRunnerUnavailable={state.isRunnerUnavailable}
                onRetry={
                  executionDisabled
                    ? undefined
                    : lastExecutionType === "submit"
                      ? handleSubmit
                      : handleRun
                }
              />
            ) : resultsVisible ? (
              interviewerPanel
            ) : null}
          </PanelErrorBoundary>
        </SolverResultsTabs>
      </div>
      {hasChatColumn ? (
        <section
          aria-label="AI interviewer"
          data-testid="interviewer-column"
          className="flex w-2/5 min-w-60 flex-col border-l border-[var(--color-border-section)]"
        >
          <PanelErrorBoundary name="AI interviewer">{interviewerPanel}</PanelErrorBoundary>
        </section>
      ) : null}
    </div>
  );

  // Keep the same dialog subtree when sibling panels change at the phone breakpoint.
  const dialogs = (
    <Fragment key="dialogs">
      <ImportDialog
        isOpen={canImport && showImportDialog}
        onClose={() => setShowImportDialog(false)}
        onSubmit={handleImportProblem}
        importStatus={state.importStatus}
        disabledReason={importDisabled ? "Import is unavailable while code is running." : null}
      />

      <ConfirmDialog
        isOpen={confirmingReveal && revealAllowed}
        title="Show the solution to the candidate?"
        message="This can't be undone."
        confirmLabel="Show solution"
        onConfirm={() => {
          setConfirmingReveal(false);
          revealRequested.current = true;
          handleRevealSolution();
        }}
        onCancel={() => setConfirmingReveal(false)}
      />

      <ConfirmDialog
        isOpen={confirmingEnd && endAllowed}
        title="End the interview and create the scorecard?"
        message="The AI interviewer stops and scores the interview."
        confirmLabel="End interview"
        onConfirm={() => {
          setConfirmingEnd(false);
          interviewer.endInterview();
        }}
        onCancel={() => setConfirmingEnd(false)}
      />

      <ConfirmDialog
        isOpen={confirmingStart && startAllowed}
        title="Start the AI interviewer?"
        message={
          state.mode === "interview"
            ? "It watches the candidate's code, asks questions, and scores the interview when it ends."
            : "It watches your code, asks questions, and scores the session when you end it."
        }
        confirmLabel="Start"
        onConfirm={() => {
          setConfirmingStart(false);
          confirmToggle(true);
        }}
        onCancel={() => setConfirmingStart(false)}
      />

      <ConfirmDialog
        isOpen={confirmingTurnOff && turnOffAllowed}
        title="Turn off the AI interviewer?"
        message="The chat and the scorecard are cleared for both of you."
        confirmLabel="Turn off"
        onConfirm={() => {
          setConfirmingTurnOff(false);
          confirmToggle(false);
        }}
        onCancel={() => setConfirmingTurnOff(false)}
      />

      {interviewer.scorecard ? (
        <ScorecardModal
          returnFocusRef={viewScorecardRef}
          scorecard={interviewer.scorecard}
          viewer={isInterviewerRole ? "interviewer" : "candidate"}
          onClose={interviewer.dismissScorecard}
        />
      ) : null}
    </Fragment>
  );

  if (isPhone) {
    const tabPanelProps = (panel: SolverPanel) => ({
      role: "tabpanel",
      id: `${phoneIdPrefix}-panel-${panel}`,
      "aria-labelledby": `${phoneIdPrefix}-tab-${panel}`,
      hidden: phonePanel !== panel,
      className: `min-h-0 flex-1 flex-col overflow-hidden ${phonePanel === panel ? "flex" : "hidden"}`,
    });

    return (
      <div className="flex flex-1 flex-col overflow-hidden" data-testid="solver-page">
        <SolverPanelTabs
          activePanel={phonePanel}
          onPanelChange={setPhonePanel}
          idPrefix={phoneIdPrefix}
        />
        {hintAnnouncement}
        <div {...tabPanelProps("problem")}>{problemContent}</div>
        <div {...tabPanelProps("code")}>
          {canRevealSolution || canImport ? toolbar : null}
          {editorContent}
        </div>
        <div {...tabPanelProps("results")}>{resultsContent}</div>
        <div
          ref={actionBarRef}
          className="flex shrink-0 flex-wrap items-center justify-end gap-4 border-t border-[var(--color-border-section)] px-4 py-2"
          data-testid="solver-action-bar"
        >
          {/* The chat lives in a Results tab here, so it stays 1 tap away from every panel. */}
          <button
            type="button"
            data-testid="open-interviewer-button"
            aria-label={
              phonePanel === "results" && activeTab === "interviewer"
                ? undefined
                : unreadName(interviewer.unread)
            }
            className="ui-ghost-button mr-auto px-0 py-1.5 text-xs"
            onClick={() => handleResultsTabChange("interviewer")}
          >
            <MessageSquare size={12} aria-hidden="true" />
            AI interviewer
            {interviewer.unread > 0 &&
            !(phonePanel === "results" && activeTab === "interviewer") ? (
              <span
                aria-hidden="true"
                className="rounded-full bg-[var(--color-info-subtle)] px-1.5 text-xs text-[var(--color-info-text)]"
              >
                {interviewer.unread}
              </span>
            ) : null}
          </button>
          <SolverRunButtons
            onRun={handleRun}
            onSubmit={handleSubmit}
            disabled={executionDisabled}
          />
        </div>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden" data-testid="solver-page">
      {(import.meta.env.DEV || import.meta.env.MODE === "e2e") &&
        connected &&
        new URLSearchParams(window.location.search).get("voiceLab") === "1" && <SolverVoice />}
      <Group orientation="horizontal" id="solver-layout">
        <Panel
          id="problem"
          panelRef={problemPanel.ref}
          defaultSize={PANEL_SIZES.problem.defaultSize}
          minSize={PANEL_SIZES.problem.minSize}
          collapsible
          collapsedSize={PANEL_SIZES.collapsed}
          onResize={problemPanel.onResize}
        >
          {problemContent}
        </Panel>

        <Separator
          id="solver-main-separator"
          className="solver-resize-handle solver-resize-handle-column"
          aria-label="Resize problem panel"
        />

        <Panel
          id="right-col"
          defaultSize={PANEL_SIZES.rightColumn.defaultSize}
          minSize={PANEL_SIZES.rightColumn.minSize}
        >
          <Group orientation="vertical" id="right-column">
            <Panel
              id="editor"
              defaultSize={PANEL_SIZES.editor.defaultSize}
              minSize={PANEL_SIZES.editor.minSize}
            >
              <div className="flex h-full flex-col">
                {toolbar}
                {editorContent}
              </div>
            </Panel>

            <Separator
              id="solver-results-separator"
              className="solver-resize-handle solver-resize-handle-row"
              aria-label="Resize results panel"
            />

            <Panel
              id="results"
              panelRef={resultsPanel.ref}
              defaultSize={PANEL_SIZES.results.defaultSize}
              minSize={PANEL_SIZES.results.minSize}
              collapsible
              collapsedSize={PANEL_SIZES.collapsed}
              onResize={resultsPanel.onResize}
            >
              {resultsContent}
            </Panel>
          </Group>
        </Panel>
      </Group>

      {hintAnnouncement}
      {dialogs}
    </div>
  );
}
