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
- `apps/client/src/providers/roomSocketBindings.ts:370`: The hint notice also fires on the HINT_PENDING the server sends again after it rejects a hint request, which restates a pending request instead of saying one happened now (R-13). Fix: Skip the notice when requestedBy is this user and when the requestId was already announced, for example by keeping the last notified requestId in the handler closure.
- `apps/client/src/providers/roomSocketBindings.ts:321`: executionStartedBy is a sync field that no run event records, so an older ROOM_SYNC that arrives late overwrites the starter name while executionInProgress stays protected. Fix: Add "executionStartedBy" to RUN_FIELDS (and to LOAD_FIELDS) so the run events record it and an older sync skips it.
- `apps/client/src/providers/roomSocketBindings.ts:404`: A real pick loses its notice and its move to the Solver when a room sync at the same or a newer version, which already carries the picked problem, arrives before the PROBLEM_LOADED. Fix: Suppress the pick only when the problem now shown is a different problem than the loaded one, and let the missing pickedBy keep handling join, reload and reconnect.
- `e2e/tests/10-problem-flow.spec.ts:40`: The automatic move to the Solver races goToSolver in the e2e flow where the partner picks, and retries are 0. Fix: After a partner's pick, wait for the move with `await expect(page).toHaveURL(/\/solve$/)` in place of goToSolver, in this spec and any other flow that calls goToSolver right after the partner picks.
