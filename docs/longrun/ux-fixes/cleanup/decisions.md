# Cleanup decisions for the owner

These findings need a product or layout decision that the spec doesn't make. No group fixes them until the owner picks an option.

## D1. Where the notice overlay sits (t10c-e2e-run-result r1, and the position half of t02-notices "Fix first")

- Finding: The overlay starts at `top-14` (NoticeStack.tsx:79), so in the Solver a notice covers the Run and Submit row. A notice with no buttons lets clicks through (NoticeStack.tsx:27). That means a click on its text presses a button the person can't see. Group c2 entry 1 adds a dismiss control to the room error notice, but the position stays.
- Options:
  - (a) Move the stack to the bottom of the viewport, raised above the phone action bar below 768px.
  - (b) Start the stack below the toolbar row. It then covers the first lines of the editor.
  - (c) Keep the position and rely on the dismiss control and click-through.
- Recommendation: (a). The toolbar row is where people click most. On desktop the bottom is the Results area, and below 768px the stack must not cover the bottom bar that holds Run and Submit (AC-F5).

## D2. The remote cursor's name label covers code (t09-cursors r1)

- Finding: The label always shows above the remote cursor (remoteCursors.ts:131-143) and covers the line above it. AC-F1 says the cursor and selection show "with their display name".
- Options:
  - (a) Keep the label always shown.
  - (b) Hide the label after about 3 seconds with no change to that person's cursor or selection, and show it again on the next change. The colored cursor and selection stay.
  - (c) Show the label only on hover.
- Recommendation: (b), if the owner reads AC-F1 as allowing it. The name shows whenever the partner is active, and it stops covering code when they are idle.

## D3. At phone width, a hint that streams while another tab shows is hidden and not announced (t25-solver-phone r1 and r2)

- Finding: The hint output and its live region are inside the Problem tab panel, which gets the `hidden` attribute while Code or Results shows (SolverPage.tsx:389-404).
- Options:
  - (a) Bring the Problem tab forward when a hint starts streaming, the way a run brings Results forward.
  - (b) Show a dot on the Problem tab, and announce "Hint ready" from a live region outside the tab panels. This adds new copy.
  - (c) Leave it.
- Recommendation: (a). It's 1 small change in SolverPage, and the hint was requested or approved by the people in the room, so the switch isn't a surprise. Do it after groups c1 (SolverPage) and c3 (ProblemHintStatus) merge.

## D4. The "AI interviewer" button in the phone bottom bar (t25-solver-phone r1 and r2)

- Finding: The bottom bar has an "AI interviewer" button with an unread badge (SolverPage.tsx:414-429). AC-F5 only puts Run and Submit in the bar. `interviewChat.test.tsx` uses the button in `openAiTab`.
- Options:
  - (a) Keep it and record it as an accepted addition to AC-F5.
  - (b) Replace it with an "AI interviewer" phone panel tab in interview rooms (AC-F39 allows that), and update `openAiTab`.
  - (c) Remove it. The chat stays reachable through Results, then the AI interviewer tab.
- Recommendation: (a). It doesn't crowd Run and Submit, and without it the chat is 2 taps away from the Code panel.

## D5. The rate limit for the timer target (t07-server-timer r1)

- Finding: Target changes use the toggle limit value (`RATE_LIMIT_INTERVIEWER_TOGGLE`, default 10 per hour), keyed by IP only (interviewerHandler.ts:79-94). The target already has its own bucket (`interviewer-target`), so it doesn't share a count with the toggle. It is shared across all rooms from that IP.
- Options:
  - (a) Keep it as is.
  - (b) Key the bucket by room and IP.
  - (c) Give the target its own config value with a higher limit.
- Recommendation: (a). 10 target changes per hour is enough for normal use, and the spec puts rate-limit changes out of scope.
