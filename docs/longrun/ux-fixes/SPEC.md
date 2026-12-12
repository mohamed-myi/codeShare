# Spec: ux-fixes

## Outcome

The web client gets 86 usability, accessibility and layout fixes from the UX review (F1 to F88, without F46, the open "Visual" item, and F75, whose dialog AC-F19 removes). Pairs can see each other's cursors and actions, Mock Interview has a timer and a clearer scorecard, errors say what to do next, every dialog works with a keyboard, and the Solver works at phone width. No feature is added beyond the listed fixes.

## Acceptance criteria

Each criterion keeps its review number. "Notice" means the overlay notice from AC-F56. "Announced" means the text reaches a screen reader through a live region or `role="alert"`.

### Pairing and presence

- **AC-F1.** Each remote person's cursor and selection show in the editor in that person's color with their display name. Name and color are set from the display name on join. The same name always gives the same color.
- **AC-D2.** A remote person's name label hides after 3 seconds with no change to that person's cursor or selection, and shows again on their next change. The colored cursor and selection stay visible.
- **AC-F2.** When a person picks or switches a problem, every person in the room moves to the Solver and sees a notice: "Alex picked Two Sum" or "Alex switched to Contains Duplicate. The editor was reset." The notice and the move only happen for a real pick or switch. A join, a reload or a reconnect that receives the current problem again shows no notice and moves nobody. When the editor reset failed, the notice leaves out the second sentence.
- **AC-F7.** While the host waits alone, the waiting banner has a "Copy invite link" button. The room code in the header is labelled "Share".
- **AC-F36.** An offline person shows a hollow dot and the word "offline". The dot has a screen reader label with the name and the state.
- **AC-F37.** A hint request shows as a notice from any view and is announced.
- **AC-F50.** "Waiting for partner" shows once, in the banner. The header text is removed.
- **AC-F57.** While code runs, the status says who started it and which action: "Alex is running visible tests..." or "Alex is submitting...". A person who joins during the run sees the same text.
- **AC-F74.** After a copy, the button shows the word "Copied" and it is announced.
- **AC-F77.** When a person presses Leave room, or stays disconnected past the server's reconnect grace period, the others see a notice: "Blair left the room". A reload or a short disconnect shows no notice.
- **AC-F79.** The share control calls `navigator.share` when the browser supports it. Copy stays as the fallback.

### Mock Interview

- **AC-F9.** "Reveal" is named "Show solution". It first asks "Show the solution to the candidate? This can't be undone." After confirm, the candidate sees a notice.
- **AC-F10.** The scorecard stays available after its dialog closes, for as long as the page stays open. The AI tab has a "View scorecard" button once the interview ends. A reload isn't covered.
- **AC-F12.** Interview rooms show a shared elapsed timer in the header. It starts at the first problem pick, keeps running across later picks and solved problems, and stops only when the interviewer presses End interview. End interview works when the AI interviewer is off. The interviewer can set a target of 5 to 180 minutes until the interview ends, and both people see it. The server sends the elapsed time as it measured it, so a reload, a late join and clients with wrong clocks show the same time. The server rejects a target from a candidate, in a Collaboration room, outside the range, or after the end, with an error event.
- **AC-F39.** In interview rooms at 768px and wider, the AI chat stays visible in its own column next to the results while code runs or results show. Below 768px it is 1 of the Solver tabs.
- **AC-F40.** The AI tab is named "AI interviewer".
- **AC-F41.** Every chat message shows its author's name, which the server sets on the message. The chat input is hidden for the human interviewer role.
- **AC-F42.** "End interview" first asks "End the interview and create the scorecard?".
- **AC-F43.** When the scorecard reports 0 total tests, Correctness shows "Not scored: the code never ran" in place of a score.
- **AC-F44.** The scorecard has a 1-line summary at the top, and each set of dots has its number next to it, such as "3/4".
- **AC-F58.** The "Interview Mode" badge is removed from the toolbar.
- **AC-F61.** The AI tab's empty-state text is different for the candidate and the interviewer, and each addresses that role.
- **AC-F62.** "Compiling your scorecard..." has a spinner next to it.
- **AC-F63.** An interview under 60 seconds shows "under 1 min". Longer ones show minutes and seconds, such as "4 min 12 s".
- **AC-F64.** The scorecard's own labels and headings say "you" in the candidate's view and "the candidate" in the interviewer's view. Text written by the AI isn't changed.
- **AC-F76.** After a problem change, the AI tab only shows messages for the current problem, under the line "Earlier messages hidden". The server keeps the full transcript, and the AI and the scorecard still use it.

### Errors and empty states

- **AC-F8.** An execution error that isn't caused by the user's code or by a limit the user hit shows "The code runner isn't available right now. Your code is safe. Try again in a minute." once, in Results, with a Retry button and a link to the Status page. It doesn't also show as a notice. No provider name or status code reaches the client. The message clears on the next run.
- **AC-F11.** Any unknown URL shows a "Page not found" page with a link to Home.
- **AC-F17.** When the Join page's request fails, it shows "Couldn't reach CodeShare" with a Retry button. "Room not found" only shows when the server says the room doesn't exist.
- **AC-F27.** The client learns whether import is on when it joins the room, and hides every Import control when it's off.
- **AC-F53.** A search with no results says "No matches for 'X'" with a "Clear filters" button, and the count reads "0 of <total>".
- **AC-F55.** "Finish the current execution before requesting a hint" only shows when hints remain. With none left, the text says no hints are left.
- **AC-F56.** Errors and notices show as an overlay that doesn't move the layout. Errors use `role="alert"` and other notices use a polite live region. A notice can carry 1 action button and can stay until dismissed, which the editor-reset notice uses. The waiting banner stays a banner.
- **AC-D1.** The notice overlay sits at the bottom of the viewport. It never covers the header, the Solver toolbar row, or Run and Submit. Below 768px in the Solver it sits above the bottom action bar.
- **AC-F72.** Create and Join stay enabled. With an empty name, submit shows "Enter a display name" under the field and makes no request.

### Navigation and control

- **AC-F19.** The "Join" control is removed from the room header, and the Join room dialog it opened is deleted.
- **AC-F20.** "CodeShare" in the header links to Home, and the room header has a "Leave room" button. Inside a room, both ask "Leave this room?" first, and a confirmed leave tells the server before the page changes.
- **AC-F21.** "Back to Solver" is hidden until a problem is picked.
- **AC-F28.** The switch dialog has the title "Switch to <problem>?", the text "This resets the shared code and hints for both of you." and a "Switch problem" button.
- **AC-F80.** The legal pages and the Status page have a footer with links to Home, Privacy, Terms and Status.

### Forms

- **AC-F14.** The Home fields have visible labels above them, in the Join page's style.
- **AC-F15.** Enter submits the form on Home and on the Join page.
- **AC-F16.** A Home error has `role="alert"`, is linked to its field with `aria-describedby`, and the field has `aria-invalid`.
- **AC-F87.** The display name field has `autoComplete="nickname"`.

### Keyboard and accessibility

- **AC-F4.** While the editor has focus, a visible hint shows the key that makes Tab move focus out of the editor, for the user's platform.
- **AC-F29 to AC-F32.** 1 shared dialog component is used by every dialog (Import, Confirm, Room code, Scorecard, and the Help guide from AC-F47). It moves focus inside on open, keeps Tab inside, closes on Escape, returns focus to the opening control, and uses its heading as its accessible name.
- **AC-F34.** The Solver's bottom tabs use `tablist`, `tab` and `aria-selected`, and the arrow keys move between them.
- **AC-F38.** Cmd/Ctrl+Enter runs and Cmd/Ctrl+Shift+Enter submits, from the editor and from the page. The button tooltips show the shortcuts.
- **AC-F70.** Each page has its own title: "CodeShare" on Home, "Join room <code> | CodeShare", "Problems | <code> | CodeShare", "<problem> | <code> | CodeShare" in the Solver, and "Status", "Privacy", "Terms" and "Page not found" each followed by " | CodeShare".
- **AC-F73.** The Home tabs have `aria-controls` and `role="tabpanel"` panels, and the arrow keys move between them.
- **AC-F82.** With "reduce motion" on, every animation and transition is stopped or shortened, including spinners, pulses and the select menu.
- **AC-F83.** Every page has a "Skip to content" link as its first focusable element, and the Status page's content is in a `main` element.

### Copy and clarity

- **AC-F13.** Home has 1 line under each mode option and a line under the title: "Python, 150 NeetCode problems, AI interviewer".
- **AC-F18.** The Join page says "<host> invited you to pair on a problem." The host is the person who created the room, and the room info response carries that display name. When there's no host name, it says "You're invited to pair on a problem."
- **AC-F24.** The problem list is in NeetCode roadmap order, starting with Arrays & Hashing, with a heading per category. The category order is 1 constant in the client. Imported problems come last under "Imported".
- **AC-F47.** The room header has a "?" button that opens a short guide: the 2 modes, the hint rule, Run and Submit, the roles and the shortcuts. Run and Submit have tooltips.
- **AC-F51.** Each problem has a fixed number from its place in the roadmap order, and it doesn't change when the list is searched or filtered. Imported problems have no number.
- **AC-F52.** The Category default option is labelled "All categories".
- **AC-F54.** Hint text renders inline code in the same style as the problem description, with no raw backticks.
- **AC-F59.** The header writes "Collaboration" in full.
- **AC-F66.** The Status page uses the names "Code runner", "AI hints" and "AI interviewer". Server details are in a collapsed section.
- **AC-F71.** Home shows a "CodeShare" text wordmark in place of the "CS" mark.
- **AC-F78.** The Status page sentence uses a period in place of "--".

### Layout and phone sizes

- **AC-F5.** Below 768px wide, the Solver shows 1 panel at a time with tabs for Problem, Code and Results, and Run and Submit are in a bar at the bottom. In interview rooms the bar also has an "AI interviewer" button with an unread badge (accepted addition, owner decision D4).
- **AC-D3.** Below 768px wide, when a hint starts streaming, the Solver brings the Problem tab forward, so the hint is shown and announced.
- **AC-F6.** Below 640px wide, the room header shows the logo, a Share button, the partner avatars, the timer in interview rooms, and a menu that holds everything else, including Help and Leave room.
- **AC-F26.** At phone width, only the search box is sticky on the Problems page, and the filters are behind a "Filters" button.
- **AC-F48.** At 200% zoom the toolbar wraps and no control is cut off. The results panel starts collapsed on narrow screens.
- **AC-F81.** Home's top padding is reduced at phone width.
- **AC-F84.** Full-height layouts use `dvh` units in place of `100vh` and `h-screen`.

### Hierarchy and states

- **AC-F3.** In Mock Interview, the candidate's disabled problem rows look dimmed, and the list has the line "The interviewer picks the problem. You'll move to it automatically."
- **AC-F22.** The current problem's row has a "Current" tag and a left border.
- **AC-F23.** Problem rows are single-line, 44 to 52px tall, with title, category and difficulty in columns.
- **AC-F25.** The Category menu is as wide as its longest option.
- **AC-F45.** "Request Hint" is an outline button. Submit is the only filled button in the toolbar.
- **AC-F49.** The Problems page heading is "Problems" at 20 to 24px, next to the problem count.

### Typography, color and click targets

- **AC-F60.** Role badges use text of at least 12px.
- **AC-F67.** Legal section headings are 16px and medium weight.
- **AC-F68.** The secondary and tertiary text colors differ clearly (72% and 58% opacity), and both still pass the contrast test in `themeContrast.test.ts`.
- **AC-F85.** Status chart labels are at least 11px.
- **AC-F86.** Legal text is at most 70 characters wide (`max-width: 70ch`).
- **AC-F33.** The focus outline is 2px at 60% opacity or more, and inputs show it too.
- **AC-F35.** Every button and link is at least 24px tall, through 1 base style. Every icon-only button has a screen reader label.
- **AC-F65.** The Status page and the scorecard use the app's corner radius and color tokens. The scorecard half is checked in the scorecard task and the Status half in the Status task.
- **AC-F69.** Each difficulty has its own color token, clearly different from the other 2 and passing the contrast test, and a 3-step bar next to its text.
- **AC-F88.** Enabled buttons show the pointer cursor.

## Rules that must hold

- **R-1.** The server stays the only source of room state. Every new shared value (timer start, end and target, import flag, who started a run, host name, message author) is set on the server, sent in room state, the join payload or an event, and validated with Zod on both sides. A new room state field is also added to the client's sync field list and to the server's stored-room serialization with a default.
- **R-2.** Every new or changed socket payload and HTTP response has its type and schema in `packages/shared`. Event names come from `SocketEvents`.
- **R-3.** A notice never replaces state. A person who joins late, reloads or misses a notice still sees the correct problem, timer, run status and import setting from room state. The scorecard is the 1 exception: it stays for the open page only.
- **R-4.** Role checks stay on the server. Hiding a control on the client is never the only guard: showing the solution, ending the interview and setting the timer target are rejected by the server for the wrong role.
- **R-5.** The server still sends a result or an error for every request, so no client stays locked.
- **R-6.** No provider name, status code, stack trace or internal error text reaches the client.
- **R-7.** Every dialog uses the shared dialog component. No new hand-rolled dialog.
- **R-8.** Every dynamic message is announced: errors with `role="alert"`, the rest through a polite live region. Every icon-only control has an accessible name.
- **R-9.** Colors, radii and font sizes come from the tokens in `index.css`. No new hard-coded color.
- **R-10.** Every animation is covered by the reduced-motion rule.
- **R-11.** Display names are rendered as text nodes, never as HTML and never inside generated CSS, in notices, cursors, titles and the Join page. Presence fields read from other clients are validated before use: the name by the display name rules and the color against the fixed palette.
- **R-12.** A task may change an existing assertion only where its own criterion changes that behavior, and it changes nothing else in that test. A task that renames text or adds a confirm step also updates the Playwright spec lines that depend on it, in the same pull request.

- **R-13.** A notice only fires from an event that says the thing happened now. Room state sent on a join, a reload or a reconnect never produces a notice.

## How each kind of criterion is tested

The client tests run without CSS, so a test can't measure size or layout.

- **Behavior and text** (most criteria): Testing Library component tests at the page or component boundary, with the mock socket, and server unit tests for server behavior.
- **Sizes, colors and motion** (AC-F23, F25, F33, F35, F49, F60, F67, F68, F69, F81, F82, F84, F85, F86, F88): an assertion on the class or token the element uses, or on the text of `index.css`, in the style of `themeContrast.test.ts`.
- **Width-dependent layout** (AC-F5, F6, F26, F39, F48): a component test with a mocked `matchMedia`, plus a Playwright check at phone width in the last task.
- **Keyboard and focus** (AC-F29 to F32, F34, F38, F73, F83): Testing Library with user-event.

## Out of scope

- F46 (real legal text and the Draft banner) and the open "Visual" item.
- A logo design. F71 is a text wordmark.
- New languages, chat between people, accounts, saved history, and any change to hints, execution or the AI interviewer's behavior beyond the listed fixes.
- Changes to rate limits, room limits, deployment or infrastructure.
- The AI's transcript and behavior on the server. AC-F76 only changes what the tab shows.
- Keeping the scorecard across a reload.

## Design

- **Notices.** A `NoticeProvider` at the room shell renders an overlay stack with 2 live regions (polite and alert). `notify({kind, text, action?, isSticky?})` is passed into the socket bindings, which today only get `dispatch`. Names in notices come from event payloads. The error banner in `RoomSessionPage.tsx` becomes an alert notice, except runner errors, which only show in Results. The waiting banner stays. The editor-reset notice becomes a sticky notice with its button.
- **Dialog.** `components/Dialog.tsx` holds focus handling, Escape, the focus return and `aria-labelledby`. `ImportDialog`, `ConfirmDialog`, `RoomCodeModal` and `ScorecardModal` render inside it. `ConfirmDialog` takes a title, body and confirm label, and serves AC-F9, F20, F28 and F42.
- **Room events (server).** The problem-loaded event gets `pickedBy` (display name), `isSwitch` and `isEditorReset`, set only on a real pick. A new client event `ROOM_LEAVE` and a new server event `USER_DEPARTED` (with the display name) cover AC-F77: the server sends `USER_DEPARTED` on `ROOM_LEAVE` and when the reconnect grace period expires. `USER_LEFT` keeps its meaning. Room state gets `executionStartedBy`, set with the execution lock and cleared with it.
- **Timer (server).** Room state gets `interviewStartedAt`, `interviewEndedAt`, `interviewTargetMinutes` (nullable) and `interviewElapsedMs`, measured by the server when it sends the state. The start is set on the first problem load in an interview room and never reset. End interview sets the end, with or without the AI interviewer. A new client event sets the target and goes through the role checks in the auth middleware.
- **Timer (client).** `InterviewTimer` in the header counts up from the server's elapsed time and the time the state arrived.
- **Room info and import (server).** The room stores `hostDisplayName` at creation. `RoomInfoResponse` returns it. The join payload carries `isImportEnabled` from the server config.
- **Runner errors.** The server maps every execution error that isn't a user-code result or a user limit to 1 error type with the fixed text.
- **Messages (server).** Each interviewer message carries `authorName` and `problemId`, set by the server.
- **Presence.** `YjsProvider` sets the awareness fields `name` and `color`. `CodeEditor` draws remote cursors and selections from validated awareness state, with name labels as DOM text. Colors come from a fixed token palette picked by a hash of the name.
- **Problems list.** `apps/client/src/lib/roadmapOrder.ts` holds the roadmap category order. The client sorts and numbers the list from it.
- **Phone layout.** Below 768px the Solver renders 1 panel with a tab bar, reusing the existing panels. Below 640px the header collapses into a menu.
- **Base styles.** `index.css` holds the focus outline, pointer cursor, minimum control height, text and difficulty tokens, the reduced-motion rule for every animation, and full-height utilities based on `dvh`.
- **CI.** Task pull requests into `longrun/**` run lint, type-check, build and unit tests. The full benchmark job runs on pushes to the integration branch and on the final pull request into `main`.

## Owner decisions after review (2026-12-12)

The options are in `cleanup/decisions.md`.

- **D1:** option (a). The notice overlay moves to the bottom of the viewport (AC-D1).
- **D2:** option (b). The cursor name label hides while the person is idle (AC-D2).
- **D3:** option (a). A streaming hint brings the Problem tab forward at phone width (AC-D3).
- **D4:** option (a). The "AI interviewer" button in the phone's bottom bar stays (AC-F5).
- **D5:** option (a), **temporary**. Timer target changes keep the toggle limit value (`RATE_LIMIT_INTERVIEWER_TOGGLE`, default 10 per hour), counted per IP address across rooms. This stays as is for now and is to be looked at again later.

## Open decisions

None.
