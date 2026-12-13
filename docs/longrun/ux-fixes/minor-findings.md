# Minor findings

## t04-routes-shell (#38)
- `apps/client/src/components/SkipLink.tsx:5`: call `event.preventDefault()` before the main check, so the link never adds `#main` to the URL on screens without a main element.
- `apps/client/src/__tests__/skipLink.test.tsx:12`: start the first main with `tabIndex={0}` and assert it's still "0" after the click, so the keep-existing check can fail.

## t03-forms (#40)
- `apps/client/src/pages/HomePage.tsx:114`: the error says "Enter the 6-letter room code.", but codes include digits. Change it to "Enter the 6-character room code." and update the 2 assertions in `homePageFormEdgeCases.test.tsx`.
- `apps/client/src/pages/HomePage.tsx:79` and `JoinPage.tsx:59-60`: a repeated submit with the same error isn't announced again. Remount the alert on each failed submit, for example with a submit counter as its key.

## t05-base-styles (#41)
- `apps/client/src/index.css:71`: the focus rule is now in the base layer, so a Tailwind `outline-none` on an input would hide the focus ring. Add a test that scans the client `.tsx` sources for `outline-none`, `outline-hidden` and `focus:outline-*`, or keep the rule unlayered.
- `apps/client/src/index.css:78`: `min-height` doesn't apply to inline links. Say in the rule's comment that links inside a sentence are exempt and that standalone links need a block, flex or inline-flex display.

## t02-notices (#42)
- **Fix first.** `apps/client/src/components/NoticeStack.tsx:818`: in a 2-person room the error notice covers the Run and Submit buttons and catches mouse clicks, and it has no dismiss control. Move the stack so it can't overlap the toolbar row (for example to the bottom of the viewport), or give the state-bound error notice a dismiss control that clears `lastError`. Add a test.
- `apps/client/src/components/NoticeStack.tsx:820`: set `aria-atomic="false"` on both live region containers, so only the added notice is read.
- `apps/client/src/components/NoticeStack.tsx:818`: the stack is `z-50`, the same as the scorecard modal. Put it below the modal layer.

## t01-dialog-base (#39)
- `apps/client/src/components/Dialog.tsx:97`: with 2 dialogs open, Escape closes both and Tab can't move through the top one. Keep a module-level stack of open dialogs, and handle Escape and Tab only in the topmost one. Add a test.
- `apps/client/src/components/ImportDialog.tsx:141`: keep an empty `role="status"` container mounted while the dialog is open for progress and success text, and render the failure text in its own `role="alert"` element.

## t22-home-copy (#44)
- `apps/client/src/components/Select.tsx:7`: The pull request changes Select.tsx, which isn't in the task's files list and is claimed by the pending wave 2 task t20-problem-filters (AC-F25, Category menu width). Fix: Add Select.tsx to t22's files, or rebase t20-problem-filters on this change before it starts.
- `apps/client/src/components/Select.tsx:234`: The mode description span uses `truncate` inside an option that is also `truncate`, so the AC-F13 line can't wrap. Fix: Let the description wrap (for example `whitespace-normal` on the description span) instead of truncating it.

## t09-cursors (#47)
- `e2e/tests/00-room-lifecycle.spec.ts:74`: The new cursor label puts the partner's display name in a second DOM element, so the page-wide lookup page.getByText("Bob") can match 2 elements once both people have the editor open. Fix: Scope the lookup to the header, for example page.getByTestId("room-header").getByText("Bob"), in this pull request or in the AC-F2 task.
- `apps/client/src/lib/remoteCursors.ts:163`: The name label is always shown above the remote cursor and covers the code on the line above it. Fix: Hide the label after a short idle time and show it again when that person's selection changes.

## t06-server-room-events (#48), round 1
- `apps/server/src/handlers/problemHandler.ts:246`: When the picker's seat isn't found by socket id, the problem-loaded event leaves out pickedBy but still sends isSwitch and isEditorReset, so 'only a real pick carries these' doesn't hold. Fix: Send all 3 pick fields or none, or record the requester's user id when the request arrives and read the name by that id at commit.

## t20-problem-filters (#49), round 1
- `apps/client/src/pages/ProblemsPage.tsx:252`: At phone width the Filters button is in the sticky bar, but the panel it opens renders in the non-sticky block above the list, so after scrolling the panel opens out of view. Fix: On open, move focus to the Category select (which scrolls the panel into view), and keep the panel outside the sticky bar.
- `apps/client/src/pages/ProblemsPage.tsx:86`: Clear filters unmounts itself when it runs, so keyboard focus drops to document body. Fix: Focus the search input at the end of clearFilters (for example through a ref on the input).

## t10-room-notices (#50), round 1
- `apps/client/src/components/ResultsPanel.tsx:38`: The new 'who is running' status is dynamic text that isn't in a live region (R-8); the old 'Running...' wasn't announced either, but the text now carries information a screen reader user doesn't get. Fix: Add role="status" to the execution-running-state div.
- `apps/client/src/providers/roomSocketBindings.ts:321`: executionStartedBy is a sync field that no run event records, so an older ROOM_SYNC that arrives late overwrites the starter name while executionInProgress stays protected. Fix: Add "executionStartedBy" to RUN_FIELDS (and to LOAD_FIELDS) so the run events record it and an older sync skips it.
- `apps/client/src/providers/roomSocketBindings.ts:404`: A real pick loses its notice and its move to the Solver when a room sync at the same or a newer version, which already carries the picked problem, arrives before the PROBLEM_LOADED. Fix: Suppress the pick only when the problem now shown is a different problem than the loaded one, and let the missing pickedBy keep handling join, reload and reconnect.
- `e2e/tests/10-problem-flow.spec.ts:40`: The automatic move to the Solver races goToSolver in the e2e flow where the partner picks, and retries are 0. Fix: After a partner's pick, wait for the move with `await expect(page).toHaveURL(/\/solve$/)` in place of goToSolver, in this spec and any other flow that calls goToSolver right after the partner picks.

## t07-server-timer (#51), round 1
- `apps/server/src/ws/socketio.ts:565`: The AI interviewer's findProblem was switched from problemRepository.findById to problemService.getById, a change to the AI interviewer outside the task's files and scope that only the new AI-on timer test needs, because that test mocks ProblemService and not @codeshare/db. Fix: Revert the line and mock @codeshare/db in interviewTimer.test.ts the way interviewerHandler.test.ts does.
- `apps/server/src/handlers/interviewerHandler.ts:86`: Target changes use the toggle limit (RATE_LIMIT_INTERVIEWER_TOGGLE, default 10 per hour), in a bucket keyed by IP only, so it is shared across all rooms from that IP. Fix: Give the target its own, higher limit, or key the bucket by room as well as IP.
- `apps/server/src/handlers/interviewerHandler.ts:343`: Some timer failures go out on INTERVIEWER_ERROR or with AI interviewer text: a target rate-limit or rate-limit store failure (343, through checkIpLimit), a target whose room is gone (350, EVENT_REJECTED with INTERVIEWER_UNAVAILABLE), and an End with the AI off whose room is gone (305). All other target rejections use EVENT_REJECTED with timer text. Fix: Send target failures as EVENT_REJECTED for INTERVIEW_TARGET_SET, and use timer-specific text for timer failures when no AI session is involved.
- `apps/server/src/handlers/problemHandler.ts:267`: The timer start reaches open clients only through markEditorResetPending or broadcastRoomState after the first pick, and a narrow race skips both. Fix: Broadcast room state whenever check.startedTimer is true, whatever the outcome of the reset.
- `apps/client/src/providers/roomSocketBindings.ts:284`: R-1's client-side Zod check of the 4 timer fields has no owner: onRoomSync only checks the order fields (roomStateOrderSchema, 'other fields pass unchecked'), interviewTimerStateSchema has no production caller, and t13, which reads the fields, doesn't list R-1. Fix: Make sure t13 parses the timer fields with interviewTimerStateSchema (partial, for older servers) before it uses them.

## t11-invite-share (#53), round 1
- `apps/client/src/components/NoticeStack.tsx:79`: The pull request changes t10's NoticeStack and NoticeProvider (hidden alert region, registerBoundAlert counter) and adds tests for them, which are outside this task's files and criteria. Fix: Revert NoticeStack.tsx, NoticeProvider.tsx and the "alert region visibility" tests, and make the cancel test assert that no error text and no copy dialog appear.
- `apps/client/src/hooks/useCopyText.ts:24`: A second copy within 2 seconds is not announced, because the live region text stays "Copied" and copying the same field again doesn't change state. Fix: Clear the live region text before setting "Copied" again (or key the message per copy) and restart the timer on every successful copy.
- `apps/client/src/pages/RoomSessionPage.tsx:129`: The invite link is built from state.roomCode, which is an empty string until the room state arrives, while the waiting banner and its button already show before that. Fix: Build the invite URL from the route's roomCode (useParams), as Header already does for navigation, or hide the button until state.roomCode is set.

## t14-interview-confirm (#52), round 1
- `apps/client/src/components/SolverToolbar.tsx:128`: The confirm step skips the guard that the button has, so Confirm still sends after the control would be disabled. InterviewerPanel.tsx:187 has the same gap for End interview. Fix: Close the open confirm, or make Confirm do nothing, when the control's disabled condition becomes true (actionsDisabled || !solutionAvailable for the reveal, !connected || scorecardPending || phase === "wrapped" for End).
- `apps/client/src/components/InterviewerPanel.tsx:182`: The End interview confirm lives inside the results tab that SolverPage mounts and unmounts, so it disappears when the tab changes. Fix: Keep the confirm state and the dialog in SolverPage, outside the conditionally rendered tab, or skip the auto-switch while the confirm is open.
- `apps/client/src/providers/roomSocketBindings.ts:462`: The notice uses a different gate from the reducer. The notice checks only the version (isBeforeProblemChange), but the reducer drops a reveal whose problemId doesn't match the shown problem. Fix: Show the notice only when the reveal's problemId matches the shown problem, which is the same check the SOLUTION_REVEALED reducer case uses.
- `apps/server/src/handlers/solutionHandler.ts:72`: The interviewer's error text still names the old control: "The problem changed. Reveal the solution again." Fix: Change the text to "The problem changed. Show the solution again." and update the matching assertion in solutionHandler.test.ts:190.

## t10c-e2e-run-result (#55), round 1
- `apps/client/src/components/NoticeStack.tsx:27`: A notice with no buttons is still opaque over the Solver toolbar but now lets clicks through, so a click on its text presses the Run or Submit button hidden under it. Fix: Keep the overlay off the toolbar row (for example, start it below the toolbar or place it at the bottom), so neither clicks nor sight of Run and Submit are blocked.

## t08-server-info (#54), round 1
- `apps/client/src/providers/roomSocketBindings.ts:484`: R-1's client-side Zod check of the host name and the message author has no owner: the client parses neither INTERVIEWER_MESSAGE, INTERVIEWER_STATE nor the room info response (api.ts:79), the new shared schemas have no production caller, and t16 (author) and t18 (host name) don't list R-1. Fix: Add R-1 to t16 and t18 (or a note on each) so they parse INTERVIEWER_MESSAGE, INTERVIEWER_STATE and the room info response with the shared schemas.
- `apps/server/src/services/interviewer/interviewerState.ts:148`: Decoding a state stored before this release drops every message with no problemId when armedProblemId is null, and tags the other old messages with the current armed problem even when they were for an earlier one. Fix: Keep a legacy message with no problem to give under a fallback problemId (or the last known one) instead of dropping it.
- `apps/server/src/services/interviewer/agentSession.ts:80`: appendMessage tags a message with the problem armed when it is appended, so an AI reply generated for 1 problem gets the next problem's id when the room switches while the model call is in flight. Fix: Pass the problem the intervention was for into speak and tag the reply with it, or skip the reply in deliver() when agent.problem is no longer that problem.

## t15-scorecard (#57), round 1
- `apps/client/src/components/ScorecardModal.tsx:40`: formatDuration drops the seconds when they are 0, but AC-F63 says interviews of 60 seconds or longer show minutes and seconds. Fix: Always return `${minutes} min ${seconds} s` at 60 seconds and above. The existing /Two Sum · 15 min/ assertion still matches that text.
- `apps/client/src/components/InterviewerPanel.tsx:167`: The role="status" region for "Compiling your scorecard..." mounts together with its text, and many screen readers don't announce text that is already in a live region when the region is added. Fix: Keep an empty role="status" container mounted in the panel and render only the spinner and text inside it while scorecardPending is true.

## t12-room-nav (#58), round 1
- `e2e/support/app.ts:121`: Hiding the view toggle until a problem is picked makes goToSolver click the toggle after the automatic move has relabelled it to Problems, so 10-problem-flow.spec.ts 'lets either collaborator choose the active problem' sends Alice back to the Problems view. Fix: Make goToSolver wait for either the /solve URL or a button named 'Back to Solver', and click only by that name (or have 10-problem-flow.spec.ts:40 wait for the automatic move).
- `apps/client/src/components/Header.tsx:101`: Below 640px the mode label is removed, not moved into the menu, and AC-F6 says the menu holds everything else. Fix: Show the mode label as a non-interactive line at the top of the phone menu.
- `apps/client/src/components/Header.tsx:69`: handleHomeClick always calls preventDefault, so a Cmd/Ctrl-click or Shift-click on the CodeShare link opens the leave confirm in place of opening Home in a new tab or window. Fix: Return early without preventDefault when event.metaKey, ctrlKey, shiftKey or altKey is set, or when event.button isn't 0.
- `apps/client/src/components/HeaderMenu.tsx:969`: Choosing 'Problems' or 'Back to Solver' from the phone menu unmounts the focused menu item and moves focus nowhere, so keyboard focus drops to the document body. Fix: In HeaderMenu, move focus back to the menu button on every item select before calling onSelect, and drop the per-item workaround in Header.

## t15-scorecard (#57), round 2
- `apps/client/src/components/ScorecardModal.tsx:40`: Still present from round 1: formatDuration drops the seconds when they are 0, but AC-F63 gives minutes and seconds for interviews of 60 seconds or longer. Fix: Always return `${minutes} min ${seconds} s` at 60 seconds and above, and update the 2 formatDuration cases in scorecardView.test.tsx that expect the short form.
- `apps/client/src/components/InterviewerPanel.tsx:167`: Still present from round 1: the role="status" region for "Compiling your scorecard..." mounts together with its text, and many screen readers don't announce text that is already in a live region when the region is added. Fix: Keep an empty role="status" container mounted in the panel and render only the spinner and text inside it while scorecardPending is true.
- `apps/client/src/components/ScorecardModal.tsx:180`: The "Show full summary" button always renders, also when the summary fits on 1 line and nothing is clamped. Fix: Render the button only when the clamped paragraph overflows (scrollHeight greater than clientHeight), or keep it and accept the no-op for short summaries.

## t18-join-info (#59), round 1
- `apps/client/src/pages/JoinPage.tsx:102`: 'Couldn’t reach CodeShare' and 'You’re invited to pair on a problem.' use curly apostrophes, but the spec text and the rest of the client copy ("You'll join as Candidate" on the same page, "This can't be undone.") use straight ones. Fix: Use straight apostrophes in both strings (lines 102 and 172).

## t17-runner-errors (#60), round 1
- `apps/client/src/pages/SolverPage.tsx:275`: Retry always calls handleRun, so it repeats a Run even when the execution that failed was a Submit. Fix: Keep the failed execution's type (from EXECUTION_STARTED) in state and have Retry call handleSubmit when it was a submit.
- `apps/client/src/components/ResultsPanel.tsx:102`: The Status link navigates in the same tab, which unmounts the room session and closes the socket without the "Leave this room?" confirm the other in-room exits use. Fix: Open the Status page in a new tab with target="_blank" and rel="noopener noreferrer".
- `apps/client/src/pages/SolverPage.tsx:66`: The new effect only switches the active tab to Results and doesn't expand a collapsed Results panel, and the runner error no longer has a notice as a fallback. Fix: Expand the Results panel through resultsPanelRef and layout.expandResultsPanel when isRunnerUnavailable becomes true, the same way handleRun does.
- `apps/client/src/reducers/roomReducer.ts:240`: A stale EXECUTION_RESULT clears isRunnerUnavailable, so an older run's result can hide a newer runner error, but the same stale path keeps lastError for other error types. Fix: Leave isRunnerUnavailable unchanged in the stale EXECUTION_RESULT branch, like lastError, and update the "clears on a stale result too" test.

## t16-interview-chat (#61), round 1
- `apps/client/src/pages/SolverPage.tsx:307`: The same InterviewerPanel element moves between the results tab branch and the new chat column, so React remounts it each time the viewport crosses 768px. Fix: Keep the draft and confirm state in SolverPage or useInterviewer, or render the panel in 1 stable place and move it with layout only.
- `apps/client/src/pages/SolverPage.tsx:83`: At 768px and wider in an interview room, the AI coming on still stores the 'interviewer' tab, which now displays as 'results', so the left side jumps away from Test Cases. Fix: Skip setActiveResultsTab('interviewer') in the off-to-on effect when hasChatColumn is true.
- `apps/client/src/pages/SolverPage.tsx:266`: The chat column sits inside the collapsible results Panel, so collapsing Results also hides the AI chat at desktop width, and a partner's run only switches the tab without expanding the panel. Fix: Expand the results panel when a run starts from any user in interview rooms, or place the chat column outside the collapsible results Panel.
- `apps/client/src/providers/roomSocketBindings.ts:493`: INTERVIEWER_MESSAGE is now parsed with interviewerMessageSchema, but INTERVIEWER_STATE (the late-join and reload path) still dispatches the raw payload, while the panel now relies on authorName and problemId from that transcript. Fix: Parse INTERVIEWER_STATE with interviewerStatePayloadSchema through parseServerPayload before the order check and dispatch.

## t18-join-info (#59), round 2
- `apps/client/src/pages/JoinPage.tsx:129`: Still open from round 1: 'Couldn’t reach CodeShare' (line 129) and 'You’re invited to pair on a problem.' (line 199) use curly apostrophes, while the spec text for AC-F17 and AC-F18 uses straight ones. Fix: Use straight apostrophes in both strings.

## t13-timer (#62), round 1
- `apps/client/src/components/InterviewTimer.tsx:45`: At phone width the 'Target' button and '/ N min' stay in the header row outside the menu, so the left cluster likely overflows a 375px header. Fix: Below 640px, show only the elapsed time and target in the header and move the Target control into HeaderMenu, or use a compact form that fits.
- `apps/client/src/components/InterviewTimer.tsx:124`: The target popover doesn't close on an outside click or when focus leaves it. Fix: Close it on pointerdown outside and on focusout that leaves the form, like HeaderMenu does.
- `apps/client/src/components/InterviewTimer.tsx:124`: R-9: the popover uses Tailwind's default 'rounded' and 'shadow-lg' instead of the index.css radius token and the existing menu surface style. Fix: Use rounded-[var(--radius-md)] and the ui-select-menu surface (or its shadow) for the popover.

## t21-import-flag (#63), round 1
- `apps/client/src/pages/SolverPage.tsx:335`: The dialog is hidden by gating isOpen on canImport, but showImportDialog stays true, so the dialog can open again with no click (same pattern in ProblemsPage.tsx:361). Fix: Reset showImportDialog to false when canImport turns false (an effect on canImport), or clear it in the same place that hides the dialog.
- `apps/client/src/__tests__/importFlag.test.tsx:258`: The R-3 reconnect test and the R-1 invalid-flag tests check weaker conditions than their names say. Fix: Run the reconnect test with isImportEnabled true and assert Import stays enabled after the later room state, and assert importControls() has length 0 in the invalid-flag tests.

## t13-timer (#62), round 2
- `apps/client/src/components/Header.tsx:229`: A rejected End from the header shows no error near the header: the server answers with INTERVIEWER_ERROR, which only sets interviewerError, and that text only shows inside the AI tab. Fix: Show the interviewer error as an alert notice when End came from the header, or show it next to the header End control.
- `apps/client/src/components/Header.tsx:106`: The phone menu item 'End interview' stays active while disconnected, but the desktop button is disabled when !connected. Fix: Leave the item out of the menu, or block the confirm, while connected is false.
- `apps/client/src/components/InterviewTimer.tsx:60`: Still present from round 1: at phone width the 'Target' button and '/ N min' stay in the header row outside the menu, so the left cluster likely overflows a 375px header. Fix: Below 640px, show only the elapsed time and target in the header and move the Target control into HeaderMenu.
- `apps/client/src/components/InterviewTimer.tsx:120`: Still present from round 1: the target popover doesn't close on an outside click or when focus leaves it. Fix: Close it on pointerdown outside and on focusout that leaves the form, like HeaderMenu does.
- `apps/client/src/components/InterviewTimer.tsx:120`: Still present from round 1 (R-9): the popover uses Tailwind's default 'rounded' and 'shadow-lg' instead of the index.css radius token and the menu surface style. Fix: Use rounded-[var(--radius-md)] and the ui-select-menu surface for the popover.

## t13-timer (#62), round 3
- `apps/client/src/pages/RoomSessionPage.tsx:121`: The header End error notice keys on a change of state.interviewerError, so a refusal with the same text as the error already in state shows no notice and leaves isPending set. Fix: Clear interviewerError in room state when the header sends End, or key the effect on a counter that each INTERVIEWER_ERROR and EVENT_REJECTED for INTERVIEWER_END increments, and add a test for 2 refusals with the same text.

## t23-help-shortcuts (#64), round 1
- `apps/client/src/pages/SolverPage.tsx:124`: The page shortcut also fires from the AI chat input, which sends on any Enter (InterviewerPanel.tsx:200-201), so 1 key press does 2 actions. Fix: Skip the page shortcut when the key event comes from a text field other than the editor, or make the chat input send only on plain Enter and call preventDefault so the page listener can ignore handled events.
- `apps/client/src/pages/SolverPage.tsx:125`: Auto-repeated keydowns are not filtered, so holding the shortcut sends CODE_RUN or CODE_SUBMIT again before EXECUTION_STARTED arrives. Fix: Return early on event.repeat in the page listener, and for the editor path block a second send with a ref until the run state changes.
- `apps/client/src/pages/SolverPage.tsx:128`: The 'dialog on top owns the keyboard' guard checks only event.target, so it misses an open modal when focus has fallen to body. Fix: Skip the shortcut when any [aria-modal='true'] element is in the document, not only when the target is inside one.
- `apps/client/src/components/CodeEditor.tsx:118`: editor.addCommand registrations are never removed: in monaco-editor 0.55.1 addCommand drops the disposable from addDynamicKeybinding on the singleton StandaloneKeybindingService. Fix: Use editor.addAction (scoped by editorId and returns a disposable) for both keys and dispose the results in the effect cleanup.
- `apps/client/src/components/Header.tsx:244`: The Help button uses h-5 w-5, but the base style sets button min-height: 24px (index.css:86-89), so it renders 20px wide and 24px tall. Fix: Use h-6 w-6 so the button is a 24px circle.

## t24-solver-controls (#65), round 1
- `apps/client/src/components/InlineCode.tsx:12`: renderInlineCode only converts single-backtick spans that are already closed, so a hint can still show raw backticks, which AC-F54 rules out. Fix: While isHintStreaming is true, hold back a trailing unclosed backtick segment, and match runs of 1 or more backticks as the delimiter so double-backtick spans become code too.
- `apps/client/src/components/ProblemHintStatus.tsx:100`: The streaming hint sits inside the polite live region, and the only thing that keeps chunk-by-chunk announcements quiet is aria-busy, which some screen readers ignore. Fix: Keep the streaming output outside the live region and put only the completed hint text inside it.

## t25-solver-phone (#66), round 1
- `apps/client/src/pages/SolverPage.tsx:402`: In the phone layout the toolbar, and with it the Show solution ConfirmDialog (not portaled), sits inside the Code tab panel, so an automatic switch to Results hides an open dialog that still traps Tab. Fix: Render the reveal confirm outside the tab panels, for example by lifting it into the page's dialogs block, or don't switch panels automatically while a dialog is open.
- `apps/client/src/pages/SolverPage.tsx:400`: The hint output's polite live region (ProblemHintStatus) is inside the Problem tab panel, which uses the hidden attribute, so a hint that streams in while another tab is shown isn't announced or shown. Fix: Bring the Problem tab forward when a hint starts streaming, or show an indicator on the Problem tab.
- `apps/client/src/pages/SolverPage.tsx:411`: The bottom bar adds an "AI interviewer" shortcut button with an unread badge. AC-F5 only puts Run and Submit in the bar. Fix: Keep a visible way to open the chat at phone width, such as an AI interviewer phone tab in interview rooms, which AC-F39 allows, before removing the button. Deleting the button alone breaks interviewChat's openAiTab.
- `apps/client/src/pages/SolverPage.tsx:29`: PHONE_QUERY uses media query range syntax, (width < 768px), which Safari before 16.4 treats as never matching. The query next to it uses min-width. Fix: Use "(max-width: 767.98px)", the exact opposite of CHAT_COLUMN_QUERY, and update the edge-case test's matchMedia mock to parse it.
- `apps/client/src/__tests__/solverPhoneLayout.test.tsx:568`: The loop that checks every control stays inside the toolbar can't fail, because it only iterates buttons it found within the toolbar. Fix: Assert the expected controls by test id (run, submit, reveal, import and the 2 toggles) inside the toolbar instead.

## t25-solver-phone (#66), round 2
- `apps/client/src/pages/SolverPage.tsx:402`: Still present from round 1: in the phone layout the toolbar, and with it the Show solution ConfirmDialog (Dialog.tsx doesn't use a portal), sits inside the Code tab panel, so an automatic switch to Results hides an open dialog that still traps Tab. Fix: Render the reveal confirm outside the tab panels, for example in the page's dialogs block, or don't switch panels automatically while a dialog is open.
- `apps/client/src/pages/SolverPage.tsx:400`: Still present from round 1: the hint output's polite live region is inside the Problem tab panel, which uses the hidden attribute, so a hint that streams in while another tab is shown isn't announced or shown. Fix: Bring the Problem tab forward when a hint starts streaming, or show an indicator on the Problem tab.
- `apps/client/src/pages/SolverPage.tsx:411`: Still present from round 1: the bottom bar adds an "AI interviewer" shortcut button with an unread badge, but AC-F5 only puts Run and Submit in the bar. Fix: Keep a visible way to open the chat at phone width, such as an AI interviewer phone tab in interview rooms (AC-F39 allows it), before removing the button.
- `apps/client/src/pages/SolverPage.tsx:29`: Still present from round 1: PHONE_QUERY uses media query range syntax, (width < 768px), which Safari before 16.4 treats as never matching, while the query next to it uses min-width. Fix: Use "(max-width: 767.98px)" and update the edge-case test's matchMedia mock to parse it.
- `apps/client/src/__tests__/solverPhoneLayout.test.tsx:569`: Still present from round 1: the loop that checks every control stays inside the toolbar can't fail, because it only iterates buttons it found within the toolbar. Fix: Assert the expected controls by test id (run, submit, reveal, import and the 2 toggles) inside the toolbar instead.

## t27-titles-labels (#67), round 1
- `apps/client/src/pages/SolverPage.tsx:455`: The 2 Solver resize handles are focusable controls with no accessible name, and the new sweep can't see them because it mocks react-resizable-panels and leaves role=separator out of CONTROL_SELECTOR. Fix: Pass an aria-label such as "Resize problem panel" and "Resize results panel" to each Separator, which spreads extra props onto its div.
- `apps/client/src/components/AccessGate.tsx:127`: usePageTitle has no cleanup and the AccessGate lock, unavailable and checking screens set no title, so they keep the title of the page shown before them. Fix: Call usePageTitle in AccessGate's non-authorized screens (for example "Enter invite code"), or reset the title to SITE_NAME when the gate leaves the authorized state.
- `apps/client/src/__tests__/iconButtonLabels.test.tsx:374`: For /room/abc-xyz the sweep runs as soon as any main exists, which is the Join page's "Checking room..." loading main, so the Join form's controls are not reliably swept. Fix: For the Join path, wait for the Join form (for example the Join button or the display name field) before calling expectEveryControlLabelled.

## t28-browser-tests (#68), round 1
- `e2e/tests/75-keyboard-and-phone.spec.ts:64`: The test named "every room dialog" opens Import, Share Room, Help and the Leave confirm, but never the Scorecard dialog that AC-F29 also lists. Fix: Add a Scorecard keyboard check, for example after End interview in an interview room with the AI interviewer off, or rename the test so it doesn't claim every dialog.

## c2-cleanup (#71), round 1
- `apps/client/src/__tests__/cleanupC2FocusOutline.test.ts:11`: The entry 16 guard regex only accepts variant prefixes made of [\w-] characters, so it misses several Tailwind variant forms that c2.md's 'any variant prefix' covers. Fix: Widen the variant group to any non-space run that ends in ':' (for example (?:[^\s"'`{}]+:)*) and allow an optional leading '!' before the utility, then add samples for these forms to the self-check.
- `apps/client/src/pages/RoomSessionPage.tsx:183`: Dismissing the room error notice clears state.lastError, which SolverPage also renders in ResultsPanel, so the dismiss removes the error from Results as well (this follows c2.md's suggested ERROR_DISMISSED action). Fix: If the lead wants Results to keep the error, track the notice's dismissal separately (for example a dismissed flag reset when lastError changes) instead of clearing lastError; otherwise keep as designed.

## c1-cleanup (#69), round 1
- `apps/client/src/pages/SolverPage.tsx:89`: The End confirm's guard doesn't check that the AI interviewer is still on, so the moved confirm outlives the End button that opened it. Fix: Add interviewer.enabled to endAllowed, so the existing close effect also closes the confirm when the AI turns off.

## c3-cleanup (#70), round 1
- `apps/server/src/handlers/interviewerHandler.ts:116`: A rate-limit store failure on End in an interview room with no AI session still sends the AI interviewer text, which entry 4's fix rules out for an End with no AI session. Fix: In handleEnd, pass checkIpLimit a reject or unavailable text that uses TIMER_UNAVAILABLE when hasAgentSession is false.
- `apps/client/src/components/InlineCode.tsx:37`: codeText drops 1 space on each side of every code span, which no c3 entry asked for, so existing single-backtick spans change too. Fix: Keep the span text as is, or confirm with the lead that the Markdown padding rule belongs to entry 10.

## d1-notice-bottom (#74), round 1
- `apps/client/src/reducers/roomReducer.ts:297`: Only HINT_CHUNK moves hintStreamStartCount, but a stored hint is sent as a single HINT_DONE with no chunk (deliverStoredHint in apps/server/src/handlers/hintDelivery.ts), so a stored hint never brings the Problem tab forward. Fix: Also bring the Problem tab forward on a non-stale HINT_DONE that no stream came before (for example, bump the counter in the HINT_DONE case when isHintStreaming is false); HINT_DONE is never resent on a join, so R-13 still holds.
