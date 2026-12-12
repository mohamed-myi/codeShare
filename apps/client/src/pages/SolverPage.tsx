import type { CustomTestCase } from "@codeshare/shared";
import { ROOM_LIMITS, SocketEvents } from "@codeshare/shared";
import { MessageSquare } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Group, Panel, type PanelImperativeHandle, Separator } from "react-resizable-panels";
import { useParams } from "react-router-dom";
import { CodeEditor } from "../components/CodeEditor.tsx";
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
import { TestCasePanel } from "../components/TestCasePanel.tsx";
import { useHints } from "../hooks/useHints.ts";
import { useInterviewer } from "../hooks/useInterviewer.ts";
import { useLayoutState } from "../hooks/useLayoutState.ts";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { useRoom } from "../hooks/useRoom.ts";
import { useSocket } from "../hooks/useSocket.ts";
import { matchShortcut } from "../lib/shortcuts.ts";

/** At this width and wider, the AI chat of an interview room gets its own column. */
const CHAT_COLUMN_QUERY = "(min-width: 768px)";
/** AC-F5: below 768px the Solver shows 1 panel at a time. */
const PHONE_QUERY = "(width < 768px)";

export function SolverPage() {
  const { state } = useRoom();
  const { roomCode } = useParams<{ roomCode: string }>();
  usePageTitle(state.currentProblem?.title ?? "Solver", roomCode);
  const { socket, connected } = useSocket();
  const { requestHint, approveHint, denyHint } = useHints();
  const interviewer = useInterviewer();
  const layout = useLayoutState();
  const [showImportDialog, setShowImportDialog] = useState(false);
  const isWide = useMediaQuery(CHAT_COLUMN_QUERY);
  // False where matchMedia is unavailable, so that falls back to the side-by-side layout.
  const isPhone = useMediaQuery(PHONE_QUERY);
  // AC-F48: the results start collapsed on narrow screens, whatever the saved layout says.
  const [phonePanel, setPhonePanel] = useState<SolverPanel>("problem");
  const phoneIdPrefix = useId();

  const problemPanelRef = useRef<PanelImperativeHandle>(null);
  const resultsPanelRef = useRef<PanelImperativeHandle>(null);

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
  const problemEmptyMessage =
    isCandidate && state.mode === "interview"
      ? "Waiting for the interviewer to select a problem."
      : "Select a problem to begin.";

  useEffect(() => {
    if (state.importStatus?.status === "saved") {
      setShowImportDialog(false);
    }
  }, [state.importStatus]);

  // Auto-switch to results tab when execution starts
  useEffect(() => {
    if (state.executionInProgress) {
      layout.setActiveResultsTab("results");
      setPhonePanel("results");
    }
  }, [state.executionInProgress, layout.setActiveResultsTab]);

  // A runner error is only shown in Results, so it must be visible.
  useEffect(() => {
    if (state.isRunnerUnavailable) {
      layout.setActiveResultsTab("results");
      setPhonePanel("results");
    }
  }, [state.isRunnerUnavailable, layout.setActiveResultsTab]);

  // Surface the interviewer conversation only on the off->on transition;
  // remounting with an already-enabled agent must not steal the active tab.
  const prevInterviewerEnabled = useRef(interviewer.enabled);
  useEffect(() => {
    const cameOnline = interviewer.enabled && !prevInterviewerEnabled.current;
    prevInterviewerEnabled.current = interviewer.enabled;
    if (cameOnline) {
      layout.setActiveResultsTab("interviewer");
    }
  }, [interviewer.enabled, layout.setActiveResultsTab]);

  const handleRun = useCallback(() => {
    if (resultsPanelRef.current?.isCollapsed()) {
      resultsPanelRef.current.expand();
      layout.expandResultsPanel();
    }
    layout.setActiveResultsTab("results");
    setPhonePanel("results");
    socket?.emit(SocketEvents.CODE_RUN);
  }, [socket, layout]);

  const handleSubmit = useCallback(() => {
    if (resultsPanelRef.current?.isCollapsed()) {
      resultsPanelRef.current.expand();
      layout.expandResultsPanel();
    }
    layout.setActiveResultsTab("results");
    setPhonePanel("results");
    socket?.emit(SocketEvents.CODE_SUBMIT);
  }, [socket, layout]);

  // AC-F38: the shortcuts follow the same rule as the Run and Submit buttons.
  const handleShortcutRun = useCallback(() => {
    if (!executionDisabled) handleRun();
  }, [executionDisabled, handleRun]);

  const handleShortcutSubmit = useCallback(() => {
    if (!executionDisabled) handleSubmit();
  }, [executionDisabled, handleSubmit]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const action = matchShortcut(event);
      if (!action) return;
      // A dialog on top owns the keyboard.
      if (event.target instanceof Element && event.target.closest("[role='dialog']")) return;
      // Stops a focused button from also treating the Enter as a click.
      event.preventDefault();
      if (action === "run") handleShortcutRun();
      else handleShortcutSubmit();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleShortcutRun, handleShortcutSubmit]);

  const handleResetEditor = useCallback(() => {
    socket?.emit(SocketEvents.EDITOR_RESET);
  }, [socket]);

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

  const handleToggleProblemPanel = useCallback(() => {
    const panel = problemPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
    } else {
      panel.collapse();
    }
    layout.toggleProblemPanel();
  }, [layout]);

  const handleToggleResultsPanel = useCallback(() => {
    const panel = resultsPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
    } else {
      panel.collapse();
    }
    layout.toggleResultsPanel();
  }, [layout]);

  // Picking a results tab also brings the Results panel to the front in the phone layout.
  const handleResultsTabChange = useCallback(
    (tab: Parameters<typeof layout.setActiveResultsTab>[0]) => {
      layout.setActiveResultsTab(tab);
      setPhonePanel("results");
    },
    [layout.setActiveResultsTab],
  );

  const interviewerPanel = (
    <InterviewerPanel
      enabled={interviewer.enabled}
      phase={interviewer.phase}
      transcript={interviewer.transcript}
      problemId={state.problemId}
      viewerRole={isInterviewerRole ? "interviewer" : "candidate"}
      error={interviewer.error}
      scorecardPending={interviewer.scorecardPending}
      hasScorecard={interviewer.hasScorecard}
      onViewScorecard={interviewer.viewScorecard}
      connected={connected}
      canToggle={canControlInterviewer}
      onToggle={interviewer.toggleInterviewer}
      onSendMessage={interviewer.sendMessage}
      onEndInterview={interviewer.endInterview}
      onSeen={interviewer.markRead}
    />
  );

  const problemContent = (
    <PanelErrorBoundary name="Problem">
      <div className="flex h-full flex-col overflow-y-auto">
        <ProblemPanel
          problem={state.currentProblem}
          emptyMessage={problemEmptyMessage}
          hint={
            state.problemId
              ? {
                  hintsUsed: state.hintsUsed,
                  hintLimit: state.hintLimit,
                  pendingHintRequest: state.pendingHintRequest,
                  isHintStreaming: state.isHintStreaming,
                  executionInProgress: state.executionInProgress,
                  hintText: state.hintText,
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
            <h3 className="text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">
              Solution
            </h3>
            <div className="mt-3 whitespace-pre-wrap border-l border-[var(--color-border-subtle)] pl-4 font-[var(--font-family-mono)] text-sm leading-6 text-[var(--color-text-secondary)]">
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
      onRevealSolution={handleRevealSolution}
      onOpenImport={() => setShowImportDialog(true)}
      onToggleProblemPanel={handleToggleProblemPanel}
      onToggleResultsPanel={handleToggleResultsPanel}
      actionsDisabled={actionsDisabled}
      executionDisabled={executionDisabled}
      importDisabled={importDisabled}
      solutionAvailable={Boolean(state.currentProblem?.solution)}
      connected={connected}
      canImport={canImport}
      canRevealSolution={canRevealSolution}
      problemCollapsed={layout.state.problemCollapsed}
      resultsCollapsed={layout.state.resultsCollapsed}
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
        />
        <PanelErrorBoundary name="Results">
          <div className="flex-1 overflow-hidden">
            {activeTab === "testcases" ? (
              <TestCasePanel
                testCases={state.visibleTestCases}
                customTestCases={state.customTestCases}
                parameterNames={state.parameterNames}
                onAddTestCase={handleAddTestCase}
                canAddMore={state.customTestCases.length < ROOM_LIMITS.MAX_CUSTOM_TEST_CASES}
              />
            ) : activeTab === "results" ? (
              <ResultsPanel
                executionResult={state.executionResult}
                executionInProgress={state.executionInProgress}
                executionStartedBy={state.executionStartedBy}
                lastError={state.lastError}
                isRunnerUnavailable={state.isRunnerUnavailable}
                onRetry={executionDisabled ? undefined : handleRun}
              />
            ) : resultsVisible ? (
              interviewerPanel
            ) : null}
          </div>
        </PanelErrorBoundary>
      </div>
      {hasChatColumn ? (
        <section
          aria-label="AI interviewer"
          data-testid="interviewer-column"
          className="flex w-2/5 min-w-0 flex-col border-l border-[var(--color-border-subtle)]"
        >
          <PanelErrorBoundary name="AI interviewer">{interviewerPanel}</PanelErrorBoundary>
        </section>
      ) : null}
    </div>
  );

  const dialogs = (
    <>
      <ImportDialog
        isOpen={canImport && showImportDialog}
        onClose={() => setShowImportDialog(false)}
        onSubmit={handleImportProblem}
        importStatus={state.importStatus}
        disabledReason={importDisabled ? "Import is unavailable while code is running." : null}
      />

      {interviewer.scorecard ? (
        <ScorecardModal
          scorecard={interviewer.scorecard}
          viewer={isInterviewerRole ? "interviewer" : "candidate"}
          onClose={interviewer.dismissScorecard}
        />
      ) : null}
    </>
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
        <div {...tabPanelProps("problem")}>{problemContent}</div>
        <div {...tabPanelProps("code")}>
          {canRevealSolution || canImport ? toolbar : null}
          {editorContent}
        </div>
        <div {...tabPanelProps("results")}>{resultsContent}</div>
        <div
          className="flex shrink-0 flex-wrap items-center justify-end gap-4 border-t border-[var(--color-border-subtle)] px-4 py-2"
          data-testid="solver-action-bar"
        >
          {/* The chat lives in a Results tab here, so it stays 1 tap away from every panel. */}
          <button
            type="button"
            data-testid="open-interviewer-button"
            className="ui-ghost-button mr-auto px-0 py-1.5 text-xs"
            onClick={() => handleResultsTabChange("interviewer")}
          >
            <MessageSquare size={12} aria-hidden="true" />
            AI interviewer
            {interviewer.unread > 0 &&
            !(phonePanel === "results" && activeTab === "interviewer") ? (
              <span className="rounded-full bg-[var(--color-info-subtle)] px-1.5 text-xs text-[var(--color-info-text)]">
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
      <Group orientation="horizontal" id="solver-layout">
        <Panel
          id="problem"
          panelRef={problemPanelRef}
          defaultSize={40}
          minSize={20}
          collapsible
          collapsedSize={0}
        >
          {problemContent}
        </Panel>

        <Separator id="solver-main-separator" className="solver-resize-handle" />

        <Panel id="right-col" defaultSize={60} minSize={30}>
          <Group orientation="vertical" id="right-column">
            <Panel id="editor" defaultSize={65} minSize={25}>
              <div className="flex h-full flex-col">
                {toolbar}
                {editorContent}
              </div>
            </Panel>

            <Separator id="solver-results-separator" className="solver-resize-handle" />

            <Panel
              id="results"
              panelRef={resultsPanelRef}
              defaultSize={35}
              minSize={15}
              collapsible
              collapsedSize={0}
            >
              {resultsContent}
            </Panel>
          </Group>
        </Panel>
      </Group>

      {dialogs}
    </div>
  );
}
