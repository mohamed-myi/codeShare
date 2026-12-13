# Design and test notes: Room header, layout and control sizes

Part of the spec for `live-test-fixes`. Read it with `SPEC.md` before a task whose id starts with `b`.

## Design

No socket event, payload, room state field, route or data migration changes in this part. Everything is in `apps/client` and `e2e`.

### CSS foundations (AC-XB1, AC-XB2)

- Cause of XB1: Tailwind 4 puts utilities in `@layer utilities`. The `.ui-*` rules (`index.css:198-343`) are outside any layer, and an unlayered rule beats a layered one for the same property. So `.ui-ghost-button { padding: 8px 0 }` and `.ui-flat-button { padding: 10px 16px; font-size: 0.875rem }` beat `px-*`, `py-*`, `p-*` and `text-xs`.
- Fix: wrap the `.ui-*` rules in `@layer components { ... }`. Leave every other rule where it is.
- Expected visible changes, all asked for by a utility already on the element:
  - AC-XB1's samples: Submit is `ui-flat-button px-3 py-1.5 text-xs` (`SolverToolbar.tsx:159`), and Run is `ui-ghost-button px-0 py-1.5 text-xs` (`SolverToolbar.tsx:147`).
  - `ui-flat-button px-3 py-1.5 text-xs` (Submit, Retry, Add test case, Start AI interview, the hint Approve, Help and Scorecard Done): 6 px by 12 px padding and 12 px text, in place of 10 px by 16 px and 14 px.
  - `ui-ghost-button` with `px-0 py-1.5` or `py-1` (Run, Show solution, Import, the AI panel buttons): less vertical padding.
  - The notice action (`px-3 py-1`), the notice dismiss (`p-1`), the Scorecard ghost buttons and the `PanelErrorBoundary` Retry: their padding utilities apply.
  - `ProblemHintStatus.tsx:89` (the hint Deny button): the info text color applies. Because the utility then also wins over `.ui-ghost-button:hover`, the button loses its hover color change. Give it a hover utility with a token color (for example `hover:text-[var(--color-text-primary)]`), so it still changes on hover (AC-XB1). It's the only `.ui-*` button with a color utility at 134e5f3.
  - `Select.tsx:179`: the placeholder text becomes `--color-text-secondary`, as its utility asks, in place of `--color-text-primary`.
  - `RoomSessionPage.tsx:211`: `gap-1` applies. `HeaderMenu.tsx:78`: `flex` applies.
  - No dialog changes width: every `Dialog` caller (ConfirmDialog, HelpDialog, RoomCodeModal, ImportDialog, ScorecardModal) passes its own `className`, each one with `ui-dialog w-full` also has a `max-w-*`, and ConfirmDialog has no `w-full`. Nothing uses the default `ui-dialog w-full p-6` (`Dialog.tsx:83`).
- Cause of XB2: Tailwind 4.2 compiles `font-[var(--font-family-mono)]` to `font-weight: var(--font-family-mono)`, which the browser drops. `<code>` and `<pre>` still look monospace through Tailwind's base style; spans, divs and inputs don't. `font-mono` uses Tailwind's default stack, not the app's token.
- Fix: keep the `@theme` token `--font-family-mono` (`index.css:45`) as it is, because area C's font task reads it, and add `--font-mono: var(--font-family-mono);` to `@theme`. `--font-mono` is Tailwind's font namespace, so `font-mono` then uses the app's stack. Replace every `font-[var(--font-family-mono)]` with `font-mono`: `Header.tsx:169`, `InterviewTimer.tsx:65`, `RoomCodeModal.tsx:53`, `TestCasePanel.tsx:48, 55, 79, 86, 170, 188`, `ResultsPanel.tsx:146, 185, 201, 208, 214, 250, 257, 263`, `InlineCode.tsx:5`, `pages/HomePage.tsx:296`, `pages/SolverPage.tsx:375`. The `font-mono` users need no change. Neither the token nor the font family names change, so area C's `@font-face` rules (L1) still match.

### Room header (AC-H3a to AC-H3f, AC-L48, AC-L23)

- Cause: `Header.tsx:153-250` is 1 flex row. The left group (156) has `min-w-0`, so it shrinks below its `shrink-0` timer (`InterviewTimer.tsx:58`) and End interview (190). The people group (199) then starts on top of them and takes the clicks. `truncate` on flex containers (204, 206) gives no ellipsis. Share (161) wraps the room code. The nav group (220) and "?" (237) have no `shrink-0`. The menu header starts at 640 px (`Header.tsx:14`), below the width the full header needs.
- Overlap fix, at every width:
  - The left group, Share (`whitespace-nowrap`), the nav group, Leave room (`whitespace-nowrap`), "?" and "Reconnecting..." don't shrink. Below 640 px "Reconnecting..." is hidden (`max-sm:hidden`), and the "Reconnecting to the room..." banner under the header says it (AC-H3a).
  - The people group is the only part that shrinks (`min-w-0 overflow-hidden`), so a squeeze clips people and never covers a control.
  - Each person entry is `flex min-w-0`. The name is in its own `min-w-0 truncate` span with `title` set to the full name. The dot, "offline" and the role badge are `shrink-0`.
- Menu header width: the query depends on the room mode, `(max-width: 839px)` in Collaboration rooms and `(max-width: 1279px)` in interview rooms. `useMediaQuery` already follows a changed query string. Every current use of `isPhone` in `Header.tsx` (58, 77-81, 160, 178-179, 184, 217) follows the new value.
- Gaps below 640 px: the header uses 16 to 20 px gaps today (`gap-4` at 156, `gap-5` at 199, `ml-4` at 218). Below 640 px, use 12 px gaps between the header's items. The investigation's fit at 320 px (about 294 px of content in an interview room) assumes 16 px side padding, 12 px gaps, 24 px avatars and a 24 px menu button.
- Text dropped in interview rooms: hide the room code span below 640 px and make the target text visually hidden (`sr-only`) below 350 px, with CSS classes (`max-sm:hidden`, `max-[350px]:sr-only`), not new JavaScript queries.
- Avatars: a new `components/PersonAvatar.tsx`, shown in the menu header in place of the dot, name, "offline" and role badge.
  - The initial is the first code point of the trimmed name, in upper case, with `aria-hidden`.
  - The color comes from `presenceClass(presenceColor(name))` in `lib/presenceColor.ts`, the same as the cursor (R-9, R-11). Online: filled with `var(--presence-color)` and `--color-bg-primary` text. Offline: transparent with a 1 px border and text in `var(--presence-color)`.
  - The avatar is `role="img"` with the label from AC-H3c in `aria-label` and in `title`.
  - `e2e/support/app.ts:60` and `:70` (`createRoom`, `joinRoom`) check that the header text contains the name. In the menu header the name is only in the avatar's label, so these helpers check for the name or the avatar by role and name (R-12).
- People list: `HeaderMenu` gets an optional prop for the people lines. It renders them between the mode label and the `role="menu"` element, so they aren't menu items. Menu items get `shrink-0`, so the `.ui-select-menu` popup (`max-height: 240px`) scrolls in place of squeezing them to the base `min-height`.
- Home and End: `HeaderMenu.tsx:49-65` handles only Escape, the arrows and Tab. Add Home and End with `preventDefault`.
- Timer text (`InterviewTimer.tsx:61-76`): before the start (`interviewStartedAt` null) a target renders "Target {n} min". After the start it renders "/ {n} min" after the time. The Target button text (175) is "Add target" with no target and "Change target" with one, as in the menu (`Header.tsx:122`).
- Width check with real fonts: the H3 browser checks must run with the fonts hosted on the site (area C, L1), the monospace fix (AC-XB2) and the layer fix (AC-XB1) in place.
- If any AC-H3f check fails at any width with the widths and hidden texts this spec sets, the task stops: it writes the measured width of each header item at that width to `docs/longrun/live-test-fixes/blocked/b03-room-header.md` for the owner, and doesn't move the widths, change the gaps or font sizes from the values this spec sets, or hide more text.
- The header is measured without the theme toggle. Area G's task adds the toggle to the header later and runs the AC-H3f checks again. Area F's task f02 runs after this task, adds the "Ended" label and runs the AC-H3f checks in the ended state, so write the AC-H3f checks as a helper that takes the room and the state.

### Controls and dialogs (AC-L22a, AC-L22b, AC-XB4, AC-L21, AC-XB5, AC-L24, AC-L25, AC-L58, AC-NB1)

- Cause of L22: the icon-only buttons are a bare 12 to 18 px icon with no padding, or a `ui-ghost-button` with `8px 0` padding. AC-F35's base rule (`index.css:89-92`) sets only a height.
- New `apps/client/src/lib/iconButton.ts` exports `ICON_BUTTON_CLASS`, written as utilities only: `inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center`, with no `.ui-*` class. Use it on: the room menu button (`HeaderMenu.tsx:78`), the Share dialog Close (`RoomCodeModal.tsx:34-42`) and copy buttons (58-73, 86-101), the panel toggles (`SolverToolbar.tsx:97-124`), "?" Help (`Header.tsx:237`), Dismiss notice (`NoticeStack.tsx:45-52`) and Close scorecard (`ScorecardModal.tsx:151-158`). Keep each button's color classes and accessible name.
- Target form Set and Cancel (`InterviewTimer.tsx:222-227`): add side padding (`px-3`).
- L25: the form is `absolute top-full right-0 w-56` against the timer (`InterviewTimer.tsx:195`), so at 375 px it starts left of the screen. When the form opens from the menu (`isTargetButtonHidden`), make it `fixed` under the header (`top-14`), 16 px from the right edge, with width `min(14rem, 100vw - 2rem)`. With the Target button (full header) it stays a popover under the timer.
- L21 and XB5: Cancel uses `ui-ghost-button` (`ConfirmDialog.tsx:27`, `ImportDialog.tsx:168`), whose padding is `8px 0`. After AC-XB1, side padding utilities on it apply (for example `px-4 py-2`).
- L24: `RoomCodeModal.tsx:28` passes `overlayClassName="ui-overlay"`, which drops the default `p-4` (`Dialog.tsx:84`). Remove the prop.
- L58: `ScorecardModal.tsx:162-180` puts the clamped summary and the `shrink-0` toggle in 1 row. Put the summary at full width and the toggle on its own line below it.
- Scorecard in the browser tests (L58, XB4): task f03 adds an AI stub to the e2e setup. It returns a scorecard, answers the AI's other calls with "no action", and lets a test choose a short or a long summary. The browser test starts the AI interviewer in an interview room with a problem picked, ends the interview, and measures the scorecard dialog.
- NB1: rename the test in `e2e/tests/75-keyboard-and-phone.spec.ts:55` so it names the 4 dialogs it opens.

### Problems page (AC-L8a, AC-L8b, AC-L13, AC-L14)

- Cause of L8: the row grid is `44px | 2fr | 1fr | 72px` at every width (`ProblemsPage.tsx:335`), and the title (345) and category (354) truncate. At 375 px the title column is about 107 px.
- Below 640 px (the page's `isPhone`, or `max-sm:` classes): the grid drops the category column and uses a narrower number column. The title uses `line-clamp-2` in place of `truncate`, and the row's fixed `h-12` becomes a minimum height. At every width the title span gets `title={problem.title}`.
- L13: rows are full width inside the page's scroll container (206), and the base outline sits 3 px outside (`index.css:82-85`). Add `focus-visible:outline-offset-[-3px]` on the row. The base rule is in `@layer base`, so the utility wins.
- L14: the open panel renders outside the sticky bar (282-299), and the focus move to Category (79-84) scrolls the page up to it. Render the open panel inside the sticky bar (239-280) as a full-width row under Search and Filters. Keep the focus move and update its comment. The Import button stays in the block under the bar.

### Solver (AC-L28, AC-L41, AC-L47, AC-XB3)

- L28: the problem title is an h2 (`ProblemPanel.tsx:29`) and nothing is an h1. Change the title to h1. Make every section heading in the panels an h2: "Constraints:" (`ProblemPanel.tsx:50`), "Solution" (`SolverPage.tsx:372`), "Test Cases", "Custom Test Cases" (`TestCasePanel.tsx:34, 68`), "Add Test Case" (`TestCasePanel.tsx:154`) and "Console Output" (`ResultsPanel.tsx:143`). Keep the visual classes. Each of these headings shows only in some states ("Constraints:" only with constraints, "Test Cases" only with visible test cases, and only the open Results tab renders, `SolverPage.tsx:442-467`), so an h3 could follow the h1 directly.
- L41: the tabs fill the tab bar (`SolverPanelTabs.tsx:39, 59`), and the base outline sits 3 px outside. The Solver container clips the top edge and the editor covers the bottom edge. Add `focus-visible:outline-offset-[-3px]` on the tab.
- L47: the chat column is `w-2/5` of the results area (`SolverPage.tsx:471-478`), about 184 px at 768 px. Give it `min-w-60` (240 px) and let the results area take the rest (`min-w-0 flex-1`). The AI-off empty state (`InterviewerPanel.tsx:117-140`) is a centered column with `h-full` and no scrolling: give it `overflow-y-auto`, center its inner block with `my-auto` in place of `justify-center`, and give the Start button `shrink-0`.
- XB3: the base `min-height: 24px` (`index.css:89-92`) replaces a flex item's automatic minimum, so a button in a fixed-height column can shrink below its label. Give such buttons `shrink-0`. Don't add a global rule. The known case is "Start AI interview". If the check finds a short button in a file this task doesn't list, report it before editing that file.

### Status, Privacy and Terms (AC-L16a, AC-L16b, AC-XB7, AC-L17a, AC-L17b, AC-XB6, AC-L20)

- L16: the 40-character version is in an `ml-auto` span that can't break (`StatusPage.tsx:111-113`). Show the first 7 characters when the value matches `^[0-9a-f]{40}$`, with the full value in `title`. Give the row (98) `flex-wrap` and the span `min-w-0`.
- L17 labels: the value labels are a column over the plot (`TimeSeriesChart.tsx:184-187`), so the top gridline (`PAD_Y`, 18-20 and 87) runs through the top label and the baseline through "0". Move them into a left gutter outside the plot, or set each label just above its line.
- L17 dates: the time labels (221-224) show HH:MM only, and the history is oldest first. When the first and last bucket are on different local days, both labels show "MMM D, HH:MM" (month as a 3-letter English abbreviation). The same day keeps HH:MM.
- XB6: `xFor` (82-85) spaces points by index. Compute x from `bucketTs` between the first and last bucket. The hover (91-101) picks the bucket nearest the pointer in time, and the hover line and tooltip use the same x.
- L20 footer: the `<li>` is the flex item and the link inside it stays inline, so the base `min-height` doesn't apply (`Footer.tsx:16-21`). Make each link `inline-flex min-h-6 items-center`.
- L20 legal text: add vertical padding to the inline link class (`components/legal/LegalPage.tsx:8-9`). On an inline element it grows the box and the tap area without moving the lines.
- L20 summaries: add `summary` to the base rule (`index.css:89-92`) and replace the comment at 87-88 ("links inside a sentence are exempt") with one that says they get vertical padding.

## Test notes

R-12 applies to every existing assertion listed here: change it only where its criterion changes the behavior. R-17 applies to every size, overlap and font criterion. R-25 applies to every task in this part: each one adds its browser checks to its own spec file, and its pull request isn't ready until the `Browser tests` CI job passes.

New spec files in `e2e/tests` use the numbers 80 to 89, 1 file per task, so 2 tasks never add the same new file: `80-css-foundations.spec.ts` (b01, then b02), `81-room-header.spec.ts` (b03), `82-controls-dialogs.spec.ts` (b04), `83-problems-list-layout.spec.ts` (b05), `84-solver-layout.spec.ts` (b06) and `85-status-legal.spec.ts` (b07).

### CSS foundations (b01, b02)

- New Playwright checks: computed padding and the Deny button's hover color (AC-XB1), and computed `font-family` (AC-XB2). Run each before the change to see it fail. The Deny button shows in the collaboration hint request flow that `e2e/tests/50-hints.spec.ts:66-77` uses.
- b01 also makes a local before and after screenshot comparison at 375 and 1280 px. It's a reviewer's aid, not a pass or fail check. Cover Home, the Join page, Problems, the Solver in both room types, the Leave, Share, Help and Import dialogs, Status, Privacy, Terms and Not found. Keep the screenshots out of the repository. The pull request lists each changed element and the utility that caused it, and names any change that isn't in the Design's list of expected changes.
- Tests that parse the text of `index.css` may need their parser to read rules inside `@layer components`: `solverControls.test.tsx`, `problemFilters.test.tsx`, `problemsListRoadmap.test.tsx`, `statusLegalPolish.test.tsx`, `scorecardPolish.test.tsx`, `baseStyles.test.ts`, `themeContrast.test.ts`, `difficultyTag.test.tsx`, `fullHeightUnits.test.ts` and `presenceColor.test.ts`. That's a helper change, not an assertion change.
- AC-XB2: add a unit test that scans the client sources for `font-[var(`, in the style of `cleanupC2FocusOutline.test.ts`.

### Room header (b03)

- The `matchMedia` mocks come in 2 kinds:
  - Mocks that parse the pixel value: `roomNav.test.tsx`, `helpGuide.test.tsx`, `interviewEndControl.test.tsx`, `interviewTimer.test.tsx`, `iconButtonLabels.test.tsx`, `cleanupC2Room.test.tsx` and `importFlag.test.tsx`. With the new queries, 640 to 839 px gives the menu header in every room, and 640 to 1279 px in interview rooms.
  - The mock in `roomNavEdgeCases.test.tsx` matches any `max-width` query in its phone mode. The new queries work there. A JavaScript query for 350 or 640 px would also match, so use CSS classes for AC-H3b.
- Assertions that change:
  - `roomNav.test.tsx:435-490`, the AC-F6 block. "keeps Leave room in the header bar at 640px and wider" becomes 840 px in Collaboration rooms and 1280 px in interview rooms.
  - `helpGuide.test.tsx:243`, `interviewEndControl.test.tsx:124-350`, the phone cases in `interviewTimer.test.tsx`, `headerRoomCode.test.tsx`, entries 3, 9 and 10 of `cleanupC2Room.test.tsx`, and `iconButtonLabels.test.tsx`, where they depend on the 640 px boundary.
  - AC-L48: the timer tests that read the target text before the start or the "Target" button text.
  - `e2e/tests/75-keyboard-and-phone.spec.ts:177-230`: at 375 px the header shows avatars, so `getByText("Bob")` and the images named "Bob online" and "Cara online" change to the avatar names from AC-H3c ("Bob, online", "Cara, Candidate, online").
  - `e2e/support/app.ts:60` and `:70`: the header text check for the name (see Design).
- New component tests: the menu header per room mode on each side of 640, 840 and 1280 px; avatar names for online, offline, interview and Collaboration; the people lines outside `role="menu"`; Home and End (`roomNavEdgeCases.test.tsx:117-150` has the arrow key tests); and the L48 text before and after the start, with and without a target.
- New Playwright spec (`81-room-header.spec.ts`) for AC-H3b, AC-H3d, AC-H3e and AC-H3f. Create 1 Collaboration room and 1 interview room with 30-character names, and resize each through the widths. Don't create a room per width. Set the target once per room; target changes share the toggle limit of 10 per hour per IP (D5), and `/api/test/reset` clears the limits before each test.

### Controls and dialogs (b04)

- Playwright at 375 and 1280 px for AC-L22a, AC-L22b, AC-L21, AC-XB5, AC-L24 and AC-L25, and for "Dismiss notice" (AC-XB4) on the room error notice that `e2e/tests/30-custom-testcases.spec.ts:36` already raises.
- Playwright with the AI stub from f03: "Close scorecard" (AC-XB4) and the summary layout at 375 px with a long summary (AC-L58).
- Component tests: every icon-only button uses `ICON_BUTTON_CLASS` (AC-XB4 and AC-L22a, next to `iconButtonLabels.test.tsx`); the scorecard toggle follows the summary outside its row (`scorecardView.test.tsx:87-103` has the clamp toggle tests). They add to the browser checks and don't replace them.
- Existing behavior tests that stay: `interviewConfirm.test.tsx`, `sharedDialog.test.tsx`, `dialog.test.tsx`, `roomCodeModal.test.tsx`, and `interviewEndControl.test.tsx:256-350` for the target form.

### Problems page (b05)

- Unit: the `title` attribute (AC-L8b). `problemsPage.test.tsx` and `problemsListRoadmap.test.tsx` change only where they read the category column at phone width.
- `cleanupC1Problems.test.tsx:105-116` (entry 13, the focus move to Category) still holds.
- Playwright at 375 and 640 px for AC-L8a, AC-L13 and AC-L14.

### Solver (b06)

- Component test for AC-L28, in the style of `legalPages.test.tsx:61`. Cover a problem with constraints and visible test cases, and a problem with no constraints and no visible test cases, with each Results tab open, including Results with console output.
- `interviewChat.test.tsx:340-410` changes only where it reads the chat column classes.
- Playwright: AC-L41 at 375 px, AC-L47 at 768 px in an interview room, and AC-XB3 at 375, 768 and 1280 px.

### Status, Privacy and Terms (b07)

- Unit: the short hash and its `title` (`statusPage.test.tsx`); time labels across midnight and on 1 day, and x by time, with a fixed time zone (`timeSeriesChart.test.tsx`, `statusLegalPolish.test.tsx:370-422`).
- `baseStyles.test.ts:339-388`: the base rule now also lists `summary`. "sets the minimum height through 1 base style for buttons and links" still holds.
- Playwright: AC-L16b, AC-L17a and AC-L20, with `/api/status` routed to a fixture that has a 40-character version and history across midnight. Add /status to the 320 px loop in `e2e/tests/70-a11y.spec.ts:72-87` (AC-XB7).
