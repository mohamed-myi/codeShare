# Cleanup triage

1 row per bullet in `minor-findings.md`, in the same order. The group column gives the group file and its entry number, or the reason.

Counts: 58 apply (c1 20, c2 19, c3 19), 11 fixed, 10 duplicate, 5 decision, 4 skip. Total 88.

| # | Section | Finding | Status | Group or reason |
|---|---|---|---|---|
| 1 | t04-routes-shell (#38) | SkipLink: preventDefault before the main check | apply | c3 #16 |
| 2 | t04-routes-shell (#38) | skipLink test: start main with tabIndex 0 | apply | c3 #19 |
| 3 | t03-forms (#40) | "6-letter" room code text | apply | c3 #8 |
| 4 | t03-forms (#40) | Repeated failed submit isn't announced again | apply | c3 #7 |
| 5 | t05-base-styles (#41) | outline-none can hide the layered focus ring | apply | c2 #16 (also removes `focus:outline-none` at HeaderMenu.tsx:100) |
| 6 | t05-base-styles (#41) | min-height comment for inline links | apply | c2 #17 |
| 7 | t02-notices (#42) | Fix first: error notice covers Run and Submit, no dismiss | apply | c2 #1 (dismiss control). Moving the overlay is D1. |
| 8 | t02-notices (#42) | aria-atomic="false" on both live regions | apply | c2 #14 |
| 9 | t02-notices (#42) | Notice stack z-index vs the modal layer | apply | c2 #11 (the stack is z-50, dialogs are z-20) |
| 10 | t01-dialog-base (#39) | 2 open dialogs: Escape closes both, Tab stuck | apply | c2 #8 |
| 11 | t01-dialog-base (#39) | ImportDialog: mounted status region, separate alert | apply | c2 #13 |
| 12 | t22-home-copy (#44) | Select.tsx outside t22's files list | skip | Process note only. t20 and t22 are both merged, so there is nothing to change. |
| 13 | t22-home-copy (#44) | Mode description truncates and can't wrap | apply | c3 #12 |
| 14 | t09-cursors (#47) | e2e page.getByText("Bob") can match 2 elements | fixed | 00-room-lifecycle.spec.ts:74 is scoped to `room-header`. Lines 30-31 run before any editor opens. |
| 15 | t09-cursors (#47) | Cursor name label always covers the line above | decision | D2 |
| 16 | t06-server-room-events (#48) r1 | pickedBy missing while isSwitch and isEditorReset still sent | fixed | problemHandler.ts:259-261 sends all 3 or none. The picker's user id is taken when the request arrives (problemHandler.ts:225) and the name is read by that id at commit (179). |
| 17 | t20-problem-filters (#49) r1 | Phone Filters panel opens out of view | apply | c1 #13 |
| 18 | t20-problem-filters (#49) r1 | Clear filters drops focus | apply | c1 #12 |
| 19 | t10-room-notices (#50) r1 | "Who is running" text not in a live region | apply | c2 #12 |
| 20 | t10-room-notices (#50) r1 | executionStartedBy missing from RUN_FIELDS and LOAD_FIELDS | apply | c3 #6 |
| 21 | t10-room-notices (#50) r1 | Pick notice lost when a sync arrives first | apply | c3 #1 |
| 22 | t10-room-notices (#50) r1 | e2e goToSolver races the automatic move | duplicate | Of row 41 (t12 goToSolver), fixed once in e2e/support/app.ts |
| 23 | t07-server-timer (#51) r1 | AI findProblem switched to problemService | apply | c3 #18 |
| 24 | t07-server-timer (#51) r1 | Target uses the toggle limit, keyed by IP only | decision | D5 |
| 25 | t07-server-timer (#51) r1 | Timer failures on INTERVIEWER_ERROR or with AI text | apply | c3 #4 |
| 26 | t07-server-timer (#51) r1 | Timer start can miss open clients | apply | c3 #5 |
| 27 | t07-server-timer (#51) r1 | Client Zod check of the timer fields has no owner | fixed | useInterviewTimer.ts:30-51 parses with `interviewTimerStateSchema.partial()`. Header.tsx:67 and InterviewTimer.tsx:42-43 use it. |
| 28 | t11-invite-share (#53) r1 | Revert t11's NoticeStack and NoticeProvider changes | skip | Merged code depends on it: `Notice` uses `registerBoundAlert` (NoticeProvider.tsx:141-152) for RoomSessionPage's error notices. A revert would break them and has no user benefit. |
| 29 | t11-invite-share (#53) r1 | Second copy within 2s isn't announced | apply | c2 #6 |
| 30 | t11-invite-share (#53) r1 | Invite link built from empty state.roomCode | apply | c2 #5 |
| 31 | t14-interview-confirm (#52) r1 | Confirm skips the control's disabled guard | apply | c1 #9 |
| 32 | t14-interview-confirm (#52) r1 | End confirm unmounts with the results tab | apply | c1 #6 |
| 33 | t14-interview-confirm (#52) r1 | Reveal notice gate differs from the reducer | apply | c3 #2 |
| 34 | t14-interview-confirm (#52) r1 | "Reveal the solution again" text | apply | c3 #14 |
| 35 | t10c-e2e-run-result (#55) r1 | Overlay over the toolbar lets clicks through to hidden buttons | decision | D1 |
| 36 | t08-server-info (#54) r1 | Client Zod check of host name and author has no owner | duplicate | Of row 56. Host name is parsed (JoinPage.tsx:21-33) and INTERVIEWER_MESSAGE is parsed (roomSocketBindings.ts:504-512). Only INTERVIEWER_STATE is left, which is row 56. |
| 37 | t08-server-info (#54) r1 | Legacy stored state drops or mis-tags old messages | skip | Only affects interviewer states saved before this release in rooms open during the deploy. The old messages have no problem id, so any fallback id is a guess. |
| 38 | t08-server-info (#54) r1 | AI reply tagged with the next problem after a switch | apply | c3 #3 |
| 39 | t15-scorecard (#57) r1 | formatDuration drops 0 seconds | duplicate | Of row 45 |
| 40 | t15-scorecard (#57) r1 | "Compiling your scorecard..." region mounts with its text | duplicate | Of row 46 |
| 41 | t12-room-nav (#58) r1 | goToSolver clicks the relabelled toggle | apply | c2 #19 (start after t28 merges) |
| 42 | t12-room-nav (#58) r1 | Phone header drops the mode label | apply | c2 #9 |
| 43 | t12-room-nav (#58) r1 | Modifier click on CodeShare opens the confirm | apply | c2 #4 |
| 44 | t12-room-nav (#58) r1 | Phone menu select drops focus | apply | c2 #3 |
| 45 | t15-scorecard (#57) r2 | formatDuration drops 0 seconds | apply | c3 #9 |
| 46 | t15-scorecard (#57) r2 | "Compiling your scorecard..." region mounts with its text | apply | c1 #15 |
| 47 | t15-scorecard (#57) r2 | "Show full summary" shows when nothing is clamped | skip | The reviewer offered keeping it. Client tests run without CSS, so `scrollHeight` is 0 and an overflow check would hide the button in every test and break existing assertions. |
| 48 | t18-join-info (#59) r1 | Curly apostrophes on the Join page | duplicate | Of row 57 |
| 49 | t17-runner-errors (#60) r1 | Retry repeats a Run after a failed Submit | apply | c1 #1 |
| 50 | t17-runner-errors (#60) r1 | Status link leaves the room without the confirm | apply | c2 #7 |
| 51 | t17-runner-errors (#60) r1 | Runner error doesn't expand a collapsed Results panel | apply | c1 #2 |
| 52 | t17-runner-errors (#60) r1 | Stale EXECUTION_RESULT clears isRunnerUnavailable | apply | c2 #15 |
| 53 | t16-interview-chat (#61) r1 | InterviewerPanel remounts across 768px | apply | c1 #7 |
| 54 | t16-interview-chat (#61) r1 | AI coming on moves the left tabs off Test Cases | apply | c1 #10 |
| 55 | t16-interview-chat (#61) r1 | Collapsed Results hides the AI chat during a partner's run | apply | c1 #3 |
| 56 | t16-interview-chat (#61) r1 | INTERVIEWER_STATE not parsed | apply | c3 #17 |
| 57 | t18-join-info (#59) r2 | Curly apostrophes on the Join page | apply | c3 #13 |
| 58 | t13-timer (#62) r1 | Phone Target control overflows the header | fixed | Header.tsx:76-81 and 116-124 move Target into the menu below 640px. InterviewTimer.tsx:166 hides the button there. |
| 59 | t13-timer (#62) r1 | Target popover doesn't close on outside click or blur | fixed | InterviewTimer.tsx:138-151 (pointerdown) and 187-194 (blur) |
| 60 | t13-timer (#62) r1 | Popover uses default rounded and shadow (R-9) | fixed | InterviewTimer.tsx:195 uses `ui-select-menu`, and 213 uses the radius token |
| 61 | t21-import-flag (#63) r1 | Import dialog reopens without a click | apply | c1 #11 |
| 62 | t21-import-flag (#63) r1 | Weak R-3 and R-1 import flag tests | apply | c1 #20 |
| 63 | t13-timer (#62) r2 | Rejected header End shows no error near the header | fixed | RoomSessionPage.tsx:91-98 and 109-135 show it as the `header-end-error` notice |
| 64 | t13-timer (#62) r2 | Phone menu End active while disconnected | fixed | Header.tsx:127 adds the item only while `connected` |
| 65 | t13-timer (#62) r2 | Phone Target control overflows (still present) | fixed | Same code as row 58 |
| 66 | t13-timer (#62) r2 | Popover close on outside click (still present) | fixed | Same code as row 59 |
| 67 | t13-timer (#62) r2 | Popover R-9 (still present) | fixed | Same code as row 60 |
| 68 | t13-timer (#62) r3 | Header End error keyed on a text change | apply | c2 #2 |
| 69 | t23-help-shortcuts (#64) r1 | Page shortcut also fires from the AI chat input | apply | c1 #4 |
| 70 | t23-help-shortcuts (#64) r1 | Holding the shortcut repeats Run or Submit | apply | c1 #5 |
| 71 | t23-help-shortcuts (#64) r1 | Dialog guard checks only event.target | apply | c1 #14 |
| 72 | t23-help-shortcuts (#64) r1 | Monaco addCommand never removed | apply | c1 #18 |
| 73 | t23-help-shortcuts (#64) r1 | Help button 20px wide | apply | c2 #10 |
| 74 | t24-solver-controls (#65) r1 | Raw backticks in streaming and double-backtick hints | apply | c3 #10 |
| 75 | t24-solver-controls (#65) r1 | Streaming hint inside the live region | apply | c3 #11 |
| 76 | t25-solver-phone (#66) r1 | Reveal confirm hidden inside the Code tab | duplicate | Of row 81 |
| 77 | t25-solver-phone (#66) r1 | Hint live region in the hidden Problem tab | duplicate | Of row 82 |
| 78 | t25-solver-phone (#66) r1 | AI interviewer button in the bottom bar | duplicate | Of row 83 |
| 79 | t25-solver-phone (#66) r1 | PHONE_QUERY range syntax | duplicate | Of row 84 |
| 80 | t25-solver-phone (#66) r1 | Toolbar test loop can't fail | duplicate | Of row 85 |
| 81 | t25-solver-phone (#66) r2 | Reveal confirm hidden inside the Code tab | apply | c1 #8 |
| 82 | t25-solver-phone (#66) r2 | Hint live region in the hidden Problem tab | decision | D3 |
| 83 | t25-solver-phone (#66) r2 | AI interviewer button in the bottom bar | decision | D4 |
| 84 | t25-solver-phone (#66) r2 | PHONE_QUERY range syntax | apply | c1 #17 (use `(max-width: 767px)`, not 767.98) |
| 85 | t25-solver-phone (#66) r2 | Toolbar test loop can't fail | apply | c1 #19 |
| 86 | t27-titles-labels (#67) r1 | Resize handles have no accessible name | apply | c1 #16 |
| 87 | t27-titles-labels (#67) r1 | AccessGate screens keep the old title | apply | c3 #15 |
| 88 | t27-titles-labels (#67) r1 | Icon label sweep runs on the Join loading screen | apply | c2 #18 |
