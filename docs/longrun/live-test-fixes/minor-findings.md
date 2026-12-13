# Minor findings

## d08-focus-guard-regex (#75), round 1
- `apps/client/src/__tests__/focusGuardVariantForms.test.ts:61`: The new test file isn't in the task's files list, repeats what the guard's own self-check covers for AC-ND1, and copies only the guard into a throwaway src/ tree, so it will break when e01 adds the index.css scan to the guard (AC-XE9, design/E.md:79). Fix: Remove focusGuardVariantForms.test.ts, because the self-check samples in cleanupC2FocusOutline.test.ts already satisfy AC-ND1.

## e06-problem-text (#78), round 1
- `packages/db/src/seeds/data/two-pointers.ts:55`: Two Sum II keeps `index1` and `index2`, which LeetCode writes as index<sub>1</sub> and index<sub>2</sub> and which aren't in the problem's parameterNames (`numbers`, `target`). Fix: Decide whether these are names or subscripts: if they're subscripts, change them to `index_1` and `index_2` in the fixture and in 008, and add the slug to SLUGS_WITH_BARE_SUBSCRIPTS; if they're names, leave them as they are.

## d01-solution-privacy (#79), round 1
- `e2e/tests/61-solution-privacy.spec.ts:1`: The new browser spec is numbered 61, outside area D's 120 to 129 range in the spec's Design section, and the task note asked to update e2e/tests/60-interview-mode.spec.ts. Fix: Rename the file into the 120 to 129 range (for example e2e/tests/120-solution-privacy.spec.ts), or move the 2 tests into 60-interview-mode.spec.ts.
- `apps/server/src/services/__tests__/solutionPromptPrivacy.test.ts:51`: The test is named for every interviewer intervention prompt, but its loop leaves out the triggers premature_coding and churn from the InterviewerTrigger union. Fix: Add premature_coding and churn to the trigger list.

## e02-editor (#81), round 1
- `apps/client/src/components/CodeEditor.tsx:177`: The hint state is owned only by the app's action, but Monaco's built-in editor.action.toggleTabFocusMode (f1: true) is still in the F1 command palette and flips the global TabFocus, which Monaco 0.55.1 ORs with the per-editor tabFocusMode option. Fix: Keep the hint in sync with the effective mode (for example read the editor's tab-moves-focus state on change) or take over the built-in command id so the palette entry runs the app's toggle.
- `e2e/tests/91-editor.spec.ts:104`: The 'at 768 px and wider it stays at the bottom right' half of AC-L36 is only covered by the class assertion in editorThemeTabMode.test.tsx; no browser test reads the hint's box at a wide viewport (R-17 says a class assertion adds to a browser check, never replaces it). Fix: In the existing 1280 px AC-L32 test, assert the hint box's center is in the lower half of the code-editor box and its right edge is in the right half.

## f01-server-interview-end (#84), round 1
- `apps/server/src/services/interviewer/agentProblem.ts:24`: In the same state, a chat message is still forwarded to the session kept on the old problem, so the message and the AI's reply are tagged with the old problem id and the client hides them in the new problem's view. Fix: When the interview is over and the room's problem differs from the armed one, answer chat with interviewer:error 'The interview has ended.' (or tag replies so the current view shows them), and cover it with a test.

## c06-hint-status-line (#85), round 1
- `apps/client/src/components/ProblemHintStatus.tsx:81`: The status line reserves only 1 text line (min-h-5), so on a narrow problem panel the execution text wraps and the description still moves when a run starts. Fix: Keep the status text on 1 line (for example `truncate` with the full text in a `title`), so the line's height doesn't depend on the panel width.

## b05-problems-list (#86), round 1
- `e2e/tests/83-problems-list-layout.spec.ts:135`: The AC-L8a check measures the titles as soon as the first row is visible, without waiting for the self-hosted font to load. Fix: Await document.fonts.ready (page.evaluate) before measureTitles.

## f01-server-interview-end (#84), round 2
- `apps/server/src/services/interviewer/InterviewerAgent.ts:173`: The agent refuses a chat message on a problem picked after the end with commit(), which sends interviewer:error to the whole room, so the person who didn't send the message also gets the error. Fix: Send the refusal only to the sender, for example by carrying the sender's socket id in the interviewer_user_message bus event and emitting to io.to(socketId), and add a test that the partner gets no interviewer:error.

## e01-solver-panels (#87), round 1
- `e2e/tests/90-solver-panels.spec.ts:480`: The AC-XE3 'while dragged' check can pass through :hover alone, so it doesn't prove that the [data-separator="active"] rule draws the strong line. Fix: Drag past a clamp (for example the problem handle far right until the right column stops at 30%) so the pointer leaves the handle while the drag stays active, assert element.matches(':hover') is false, then read the line contrast.

## b05-problems-list (#86), round 2
- `apps/client/src/pages/ProblemsPage.tsx:288`: The open phone panel has a fractional height (about 55.4 px: pt-4 plus a 39.4 px Select trigger, whose text-[1.1rem] font size and the 1.5 line-height of text-base give a 26.4 px line box), and Chromium's scroll anchoring shifts scrollTop by whole pixels, so the AC-L14 check (e2e/tests/83-problems-list-layout.spec.ts:216) has no slack for that rounding. Fix: Give #problems-phone-filters a whole-pixel height (for example h-14) so the bar grows by an integer, or let the check compare against Math.ceil(panelHeight).
- `e2e/tests/83-problems-list-layout.spec.ts:135`: Carried from round 1, unchanged: the AC-L8a check measures the titles as soon as the first row is visible, without waiting for the self-hosted font to load. Fix: Await document.fonts.ready (page.evaluate) before measureTitles.

## c03-run-limits-refusals (#88), round 1
- **Fix first.** `apps/server/src/handlers/executionHandler.ts:270`: The execution_rejected log in takeClaim records reason: attempt.reason, which now holds the starter's display name for a run-active refusal. Fix: In the run-active branch, log a fixed reason such as "run_active" and send the text with the name only to the client. (The Privacy page says a display name is only logged when someone messages the AI interviewer.)
- `apps/server/src/__tests__/integration/runLimitRefund.test.ts:613`: The real-client open-breaker test uses a 60 ms reset timeout, so the breaker can move to half open before the run reaches the wouldReject check. Fix: Build the client for the open case with a long JUDGE0_CB_RESET_TIMEOUT_MS (for example 60_000) and keep the 60 ms value only for the half open case.

## a02-leave-frees-seat (#90), round 1
- `apps/server/src/models/__tests__/roomLeaveAndStarter.test.ts:90`: The rewrite of the old markLeft case dropped the assertion that hasLeft never appears in room state, and no other test checks the stripping at Room.ts:486. Fix: Add expect(room.toSyncPayload().users[0]).not.toHaveProperty("hasLeft") after markLeftByOlderRelease in the stored-form case at line 153.
- `apps/server/src/handlers/roomDisconnectHandler.ts:81`: With 2 room:leave events in flight on 1 socket, a failed first leave clears the mark while the second leave is still being recorded. Fix: Count in-flight leaves on socket.data and clear the mark only when the last one fails and no leave was recorded.
- `apps/server/src/middleware/authMiddleware.ts:130`: The second leave-mark check runs only after a successful room read, so a read failure during a leave still sends event:rejected to the leaver. Fix: Check isLeavingRoom in readRoom's catch (or pass the drop check into it) and drop silently before emitting event:rejected.
- `apps/server/src/handlers/roomDisconnectHandler.ts:93`: The hint cancel runs as a second write after the ack and decides by counting connected users, so a join that lands in the freed seat first keeps the request alive. Fix: In the leave path, cancel the pending request when its requester is the removed user or when the removed user was the only possible approver, without the connected-count test.

## f03-ai-panel-controls (#89), round 1
- `apps/client/src/components/InterviewerPanel.tsx:124`: The focus effect moves focus whenever a dependency changes while focus is on the body and a control was remembered, even when that control is still mounted. Fix: Remember the focused element, not only its kind, and move focus only when that element is no longer connected.
- `apps/client/src/pages/SolverPage.tsx:574`: AC-M20d's focus move works only when the Start or Turn off button itself had focus when the confirm closed. Fix: Record in SolverPage that a Start or Turn off was confirmed, and let the panel focus its target on the next enabled change when that flag is set. Add a focus check to the existing 'stays open when the window goes from ... px' tests.
- `e2e/tests/92-ai-panel-controls.spec.ts:1`: The new browser spec uses number 92. That number belongs to area E (90 to 99), and area F's range is 130 to 139 (SPEC.md Design, 'Browser test files'). Fix: Rename the file into the 130 to 139 range, for example 130-ai-panel-controls.spec.ts, and update the lock list.

## b03-room-header (#95), round 1
- `e2e/tests/81-room-header.spec.ts:426`: The interview room's disconnected check cuts the candidate first and checks 4 widths before it cuts the interviewer, so the interviewer's half measures a header with no avatars. Fix: Cut both people before running expectHeaderFits for either, so each page keeps its 2-person list while disconnected.

## e05-problems-page (#93), round 1
- `apps/client/src/__tests__/problemsListRoadmap.test.tsx:580`: AC-L33 says the fade-up CSS text check is added to the class-only AC-F3 test, but the check went into the new file fadeUpOpacityE05.test.ts and the AC-F3 test still asserts only that an opacity class exists. Fix: Call the same keyframes and fill-mode assertion from the AC-F3 test (or move it there) so that test is no longer class-only.
- `apps/client/src/pages/ProblemsPage.tsx:114`: pickedTitle prefers state.currentProblem.title without checking that currentProblem.id equals state.problemId. Fix: Use currentProblem.title only when currentProblem.id === state.problemId, and otherwise fall back to the list lookup by problemId.
- `apps/client/src/hooks/useProblemFilters.ts:14`: A stored category is accepted as any string, so a category that matches no option is restored. Fix: Drop a restored category that isn't in the page's categories list, the same way an unknown difficulty is ignored.

## d02-solution-reveal-state (#94), round 1
- `apps/client/src/reducers/roomReducer.ts:338`: A stale solution:revealed still sets the solution text when the newer room state already says the solution isn't shown for the same problem. Fix: In the SOLUTION_REVEALED case, return the state unchanged when action.isStale is true and state.isSolutionShown is false.
- `apps/client/src/components/SolverToolbar.tsx:76`: After a reveal, the focused Show solution button becomes disabled, so keyboard focus falls to the page body (R-24 says focus never stays on the body). Fix: When isSolutionShown turns true while the reveal button or body has focus, move focus to a named target in the same area, for example the Solution section heading with tabIndex -1.

## Unstable browser tests (orchestrator note, 2026-12-13)
- **Fix first.** `e2e/tests/81-room-header.spec.ts:349` (AC-H3d, "Leave room height"): failed on the job branch at 91c593a and on #96, and passed on other runs of the same code. Fix: wait for the open menu to finish its layout before measuring the item height.
- **Fix first.** `e2e/tests/83-problems-list-layout.spec.ts:183` (AC-L14, list position after opening Filters at 375 px): failed once on #96 on a branch that doesn't touch the Problems page. Fix: wait for the scroll position to settle before the comparison.
- `e2e/tests/61-solution-privacy.spec.ts:83` (AC-XD1e): failed once on the job branch at a9abbda with "Target page, context or browser has been closed", and passed on the next run.

## a03-arrival-notice (#97), round 1
- `packages/shared/src/types.ts:213`: UserJoinedPayload types isArrival as unknown, while the schema says z.boolean().optional() and the sibling isImportEnabled is typed boolean even though the client also parses it on read. Fix: Type the field as isArrival?: boolean to match the schema. The client already parses it with userJoinedPayloadSchema.shape.isArrival before use.

## b07-status-legal (#96), round 1
- `apps/client/src/pages/ProblemsPage.tsx:343`: The PR changes the phone Filters panel on the Problems page (AC-L14, area b05/E), and that file and criterion aren't in this task's files or criteria. Fix: Record it as an accepted cross-area fix for the AC-L14 CI failure, or move it to a b05 follow-up task.
- `apps/client/src/components/status/TimeSeriesChart.tsx:271`: The new value-label gutter is only in the plot row, so the first time label under the chart now starts under the gutter and not under the plot's first point. Fix: Put the time-label row in the plot column (or give it a left spacer the same width as the gutter) so both labels line up with the plot's ends.
- `e2e/tests/70-a11y.spec.ts:90` (hint consent UI) and `e2e/tests/zz-rate-limits.spec.ts:48` (global execution cap): each failed once on #98 at aa15582 and passed on a rerun of the same commit. The worker reports the same symptom in both: the problem never finished loading on the page. Look at problem loading in the browser test setup.
- AC-L14 in `83-problems-list-layout.spec.ts`: b07 (#96) changed the phone Filters panel to a whole-pixel height for this. Check that the test is now stable before changing it again.

## d03-hint-history (#98), round 1
- `e2e/tests/52-hint-history.spec.ts:180`: The browser test opens the partner (Bob) at 1280 px, so it checks the stored-hint tab move only for the requester, while design/D.md's test notes ask for the requester and the partner at 375 px. Fix: Add a partner-at-375-px case in a new spec file in the area D range, or in this spec with the owner's approval since it is locked, that checks Bob on the Code tab moves to Problem when the stored hint arrives.
- `e2e/tests/61-solution-privacy.spec.ts:120` (AC-XD1e, Collaboration room): failed once on #98 at 0bd34f0 with a truncated trace zip error ("End of central directory record signature not found"). `81-room-header.spec.ts:349` failed on the same commit in the run before it.

## s01-stable-browser-tests (#99), round 1
- `e2e/tests/zz-rate-limits.spec.ts:51`: The zz-rate-limits fix only raises the test's total time limit, and the note's 70-a11y.spec.ts:90 failure, which has the same symptom (the problem never finished loading), gets no change in the diff. Fix: Confirm from the CI output that zz-rate-limits failed on the test timeout, and either fix 70-a11y.spec.ts:90 or report its cause in the pull request.

## m1-presence-header-rejoin (#100), round 1
- `apps/client/src/__tests__/interviewerHistoryD04.test.ts:112`: The test 'is dropped when it doesn't match the shared schema' can't fail. Fix: Give the invalid payload a message, or also assert that interviewerPhase didn't change.
