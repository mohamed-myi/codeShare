# Design and test notes: Interview room

Part of the spec for `live-test-fixes`. Read it with `SPEC.md` before a task whose id starts with `f`.

## Design

### Server: the end, the target, and the AI after the end (AC-M16c, M17a, M17b, L50a, XF5, NF1, NF2)

- Shared (`packages/shared`): `SocketEvents.INTERVIEW_ENDED = "interview:ended"` (server to the room) and `SocketEvents.INTERVIEW_TARGET_CHANGED = "interview:target:changed"` (server to the others). Schemas in `validation.ts`: `interviewEndedPayloadSchema` `{ endedBy: displayNameSchema, stateVersion: stateVersionSchema.optional() }` and `interviewTargetChangedPayloadSchema` `{ minutes: interviewTargetMinutesSchema, setBy: displayNameSchema, stateVersion: stateVersionSchema.optional() }`, with types `InterviewEndedPayload` and `InterviewTargetChangedPayload`.
- Both events go in `VersionedEventPayloads` and `VERSIONED_EVENT_SET` (`apps/server/src/lib/stateVersion.ts:38-68`) and are sent only with `emitVersioned`.
- `handleEnd` (`interviewerHandler.ts:286-320`): after the `ROOM_SYNC` at line 312, send `interview:ended` to `io.to(roomCode)` with `ended.stateVersion`. `endedBy` is the display name of the seat that sent End.
- `handleTargetSet` (`interviewerHandler.ts:342-372`): after the `ROOM_SYNC` at line 371, send `interview:target:changed` to `socket.to(roomCode)` with `updated.stateVersion`.
- M17 cause: `handleToggle` (196-223) and `canStartNextSession` (`interviewerRoom.ts:90-96`) never check `interviewEndedAt`.
  - Add `INTERVIEW_OVER = "The interview has ended."` in `interviewerRoom.ts`. Keep `INTERVIEWER_ENDED` for Collaboration rooms and for a session that ended while the timer runs. `interviewerHandler.test.ts:483` imports it.
  - `handleToggle` refuses `enabled: true` in an interview room with `interviewEndedAt` set, before the rate limit.
  - `Room.isInterviewerSessionEnded()` (`Room.ts:440`) also returns true in an interview room with `interviewEndedAt` set and no session id. It keeps its `interviewerEnabled &&` guard. A session id that stays set (a scorecard compiling, or reopened after a failure, `agentScorecard.ts:231-248`) keeps it false, so End still reaches the AI. Its callers are `isSessionOpen`, `isAgentSessionOpen`, `canStartNextSession` and `toSyncPayload`. Then `canStartNextSession` is false, the supervisor (`InterviewerSupervisor.ts:207-217`) starts nothing, and the sync field tells clients the session ended. `isSessionOpen` (`interviewerHandler.ts:135-148`) sends `INTERVIEW_OVER` when the interview ended.
- XF5 cause: `handleEnd` passes with an open AI session before the first pick, `endInterviewOn` returns null, and the runner drops `interviewer_end` with no armed problem (`InterviewerAgent.ts:203-207`). Check `interviewStartedAt === null` in interview rooms, and `problemId === null` in `endAgentOnly` (258-267), before the rate limit.
- NF1 cause: `checkIpLimit`'s catch (line 116) sends `INTERVIEWER_UNAVAILABLE` for every action but the target, and the `withSession` catch (403-408) does the same. `handleEnd` knows `hasAgentSession`, so it passes the timer text to `checkIpLimit` and catches its own room write failure when no AI session is open. A failure to read the room before the handler runs keeps today's text.
- After a failed scorecard (`agentScorecard.ts:231-248` reopens the session with phase "coding"), a pick after the end re-arms today: `ProblemFlow.arm` (`agentProblem.ts:31-62`) resets the session and greets, and neither it nor `tick` checks `interviewEndedAt`. In an interview room with `interviewEndedAt` set, `ProblemFlow` doesn't arm a new problem while one is armed. `tick` then skips the triggers, since the room's problem differs from the armed one, and `endInterview` retries the scorecard on the armed problem (AC-M17b). The retry reads the editor's current code, as every End does.
- NF2: `withAuthorAndProblem` (`interviewerState.ts:143-155`) keeps a message with no problem id under `"legacy"` when no problem is armed. The earlier triage skipped this entry; the owner's scope now includes it.
- `docs/architecture.md`: add `interview:ended` and `interview:target:changed` to the timer paragraph (line 97) and to the versioned events (line 76), and say that in an interview room no new AI session starts after the end (line 118).
- Area D's L57 switch dialog says the AI starts again on the new problem. After the end in an interview room that's no longer true, so that line should only show while the interview runs.

### Client: header, timer and notices (AC-M16a, M16b, M16d, M16e, L49, L50b, L51a, L51b, L53a, XF1a, XF1b)

- M16a: the title at `Header.tsx:262` becomes "End the interview?". The header End only shows while the AI is off or its session wrapped (`RoomSessionPage.tsx:68`), and then the server creates no scorecard (`isAgentSessionOpen`, `interviewerHandler.ts:250-255`). The AI panel's confirm (`SolverPage.tsx:505-515`) keeps the AC-F42 title.
- XF1b cause: after a switch the server counts the next session as open (`Room.ts:440-446`), but the client keeps "wrapped" (`roomStateApply.ts:7-19`), so a header End reaches the new runner. Today `withSync` drops `isInterviewerSessionEnded` (`roomStateApply.ts:31-36`).
  - Keep what the last applied sync said in 1 client field that defaults to false, for example `isAiSessionOpenInSync`: true when the sync says the AI is on, its session isn't ended and no scorecard is pending. Set it each time `isInterviewerSessionEnded` applies. It doesn't depend on the phase.
  - Derive the AC-XF1b condition when rendering: the AI is on, the phase is "wrapped" and `isAiSessionOpenInSync` is true. It then holds whether the sync or area D's `interviewer:history` comes first, so a reload in the switch window also offers no End (AC-XD8).
  - The rule at `RoomSessionPage.tsx:68` becomes: the AI is off, or the phase is "wrapped" and the condition is false. With the false default, the existing `wrapped` fixture, which sets no sync fields, still offers the header End. If the next session never starts, Turn off (AC-M20a) brings the header End back.
- M16b and M16e: `InterviewTimer.tsx` renders "Ended" after the stopped time, with `tabIndex={-1}` and a ref from `Header`. Area B's header task sets its place. After the end, the target text gets a CSS class that hides it visually below 640 px (`max-sm:sr-only`, as area B hides it below 350 px), and "Ended" stays visible wherever the timer shows. f02 extends b03's AC-H3f Playwright spec with the ended state (AC-M16e).
- L53a: `Header` notes when its End button has focus. When the end arrives and that button unmounts, it focuses the "Ended" label.
- M16d and L50b: 2 new handlers in `roomSocketBindings.ts`, parsed with the shared schemas through `parseServerPayload`, then `notify({ kind: "info" })`. Neither sets state, because `ROOM_SYNC` carries the end and the target.
  - The end notice has no version check: the end is never undone, and the event is sent once.
  - The target notice is dropped when `order.isStale(payload, ["interviewTargetMinutes"])`.
- L49: `InterviewTimer.tsx:11` and `:155` check `/^\d+$/` on the trimmed text before `Number`. The message is built from `INTERVIEW_TIMER_LIMITS`.
- L51a: a hook, for example `useTargetReachedNotice`, mounted once at the room shell, not in `InterviewTimer`, because area B may render the timer differently per width. Call it in a small child component of `RoomSessionLayout` that renders nothing, so its 250 ms tick doesn't re-render the room shell. It uses `useInterviewTimer` and keeps the last base key, target and over-target flag. It notifies only when the base key and target didn't change since the last tick and the flag goes from false to true while running.
- L51b: the label at `InterviewTimer.tsx:64`.

### Client: AI panel controls (AC-M17c, M20a to M20e, L54, XF2, XF3, XF4, NF4)

- `InterviewerPanel` gets `isInterviewEnded`, `onRequestStart` and `onRequestTurnOff`. It no longer calls `onToggle(true)` itself (`InterviewerPanel.tsx:126-135`).
- `SolverPage` owns the Start and Turn off confirms next to the End confirm (`SolverPage.tsx:54-55, 112-119, 505-515`). An effect closes each one when its guard turns false.
  - Start guard: connected, AI off, interview not ended, and the person can control the AI.
  - Turn off guard: connected, AI on, no scorecard pending, and the person can control the AI.
  - NF4 cause: `endAllowed` (91-95) doesn't check `interviewer.enabled`. Add it.
- Turn off sits in the panel header (148-173) next to End. The header row wraps (AC-M20e). The chat column is 184 px wide at 768 px today; area B's L47 gives it a 240 px minimum.
- XF2 and M17c: with the AI off and `interviewEndedAt` set, the empty state (117-142) shows "The interview has ended." with no Start button and no "Only the interviewer..." line. Area D's L30 edits the same empty-state text for Collaboration rooms.
- "View scorecard" renders only in the on state's header (150-160), and the off state keeps none (AC-M20b). The client keeps no scorecard while the AI is off: when an applied versioned `interviewer:state` or room state has the AI off, the reducer sets `latestScorecard` and `scorecard` to null (`roomReducer.ts` `INTERVIEWER_STATE`, `roomStateApply.ts` `withSync`). A page that reconnects after a Turn off and a later Start applies no off state, so this rule doesn't reach it; area D's d04 clears the chat and the scorecard on the page's own `user:joined` (AC-M5g). Area D sends the stored scorecard to a join only while the AI is on, and never one from before a Turn off (AC-M5f, AC-M5g).
- L54: the text at line 196 follows `viewerRole`. XF4: the error paragraphs at 141 and 200 get `role="alert"`.
- XF3 and M20d: the panel notes which of its controls had focus. When that control unmounts after a state change, focus moves as the criteria say. The phase label and the empty-state text get `tabIndex={-1}`.
- The AI interviewer doesn't run in the e2e setup today: `e2e/playwright.config.ts` sets no `OPENAI_*` value, and `e2e/support/stub-server.mjs` only answers the Groq hint calls. AC-M20e and AC-NF3 need it on, and area B's AC-L58 and the "Close scorecard" part of AC-XB4 use the same stub (b04 runs after f03). Read `docs/benchmark.md` before this change.
  - Set `OPENAI_API_KEY` and point `OPENAI_API_URL` at the stub. The greeting is fixed text with no model call (`agentProblem.ts:54-61`).
  - The Groq hints use the same stub path. The stub tells the calls apart by `response_format.json_schema.name` in the request body (`apps/server/src/clients/OpenAIClient.ts:62-69`): "scorecard" gets a scorecard, "intervention" gets `{"action": "none", "message": "", "lineRef": null}`, and a request without a JSON schema is a Groq hint call, as today. The "none" answer keeps a slow test from opening the OpenAI breaker.
  - A test chooses a short or a long scorecard summary through `/__scenario`, so f05's AC-NF3 check needs no stub change.

### Client: chat announcements and unread names (AC-M19a, M19b, L55a, L55b)

- `roomReducer.ts` `INTERVIEWER_MESSAGE` (385-397) also sets a new field, for example `interviewerLastArrived: { message, count }`. Only that case sets it. Neither `INTERVIEWER_STATE` nor area D's replay on join (`INTERVIEWER_HISTORY`, the `interviewer:history` event) ever does.
- A new component, for example `InterviewerAnnouncer`, renders in `RoomSessionLayout` so it stays mounted on Problems and in the Solver at every width. It's a visually hidden `role="status"` region that renders "<author>: <text>" keyed by the count.
  - AI messages (`role: "interviewer"`) are announced to everyone.
  - Messages carry no author id. In interview rooms only the candidate chats, so the interviewer hears `role: "user"` messages and the candidate doesn't. In Collaboration rooms a message whose `authorName` equals this person's display name is their own. 2 peers with the same name then don't hear each other's messages.
  - The message list in `InterviewerPanel` gets no live region, so nothing is read twice.
- L55a: `SolverPage.tsx:555-569` and `SolverResultsTabs.tsx:68-76` put `aria-hidden="true"` on the number and add visually hidden text ", 1 unread message" after it.

### Scorecard (AC-M18a, M18b, M18c, L53b, L56, XF6, NF3)

- M18 cause: `generate` uses `agent.now() - session.sessionStartedAt` (`agentScorecard.ts:211`), and arming a problem resets the session (`agentSession.ts:66-78`).
  - In an interview room, read the room again first (`InterviewerAgent.refreshRoom`, `InterviewerAgent.ts:137-145`), then use `room.interviewElapsedMs()`. End commits the end before it sends `interviewer_end` (`interviewerHandler.ts:305-315`), so the read sees the stopped time. A Collaboration room keeps the session time.
  - `problemCount` is the number of different `problemId` values in `session.transcript`, plus the scored problem, without the placeholder `legacy` (AC-NF2), since `armedSession` carries old messages into the next session. `generateScorecard` (`ScorecardService.ts:84-90`) puts it on the scorecard.
  - Shared: `scorecardSchema` (`validation.ts:319-331`) gets `problemCount: z.number().int().min(1).optional()`, and `Scorecard` gets `problemCount?: number`. It must be optional: `interviewerState.ts:119` and area D's stored scorecard parse with the same schema.
  - Trade-off: N counts only problems the AI interviewer was on for. A problem picked while the AI was off, or before a Turn off cleared the transcript, isn't counted. A room counter would count every pick, but decision M18-b took the option without new stored data.
  - Client: the line at `ScorecardModal.tsx:147-149`, the Correctness label at 186, and `toMarkdown` (95-117). The title "# Interview Scorecard: Two Sum" stays.
- XF6 cause: `roomSocketBindings.ts:546-548` dispatches the raw payload. Parse it with `scorecardSchema`. On failure, log it and dispatch `INTERVIEWER_ERROR` with the fixed text, which ends the wait (`roomReducer.ts:400-401`).
- L56 cause: `ScorecardModal.tsx:120-133` keeps its own `copied` flag with an uncleared timer and no live region. Use the copy count and the timer reset of `useCopyText`, and render `CopiedAnnouncement` inside the dialog panel, because `aria-modal="true"` hides regions outside it.
- L53b cause: `Dialog.tsx:97` records the focused element on open and focuses it again at 136, which is the body for a scorecard that opened from `scorecard:ready` (`SolverPage.tsx:517-523`).
  - `Dialog` gets an optional `fallbackFocusRef`. On close, when the opener is null, the body, or no longer in the page, it focuses the fallback, and without one the first `main` with `tabindex="-1"`, as `SkipLink.tsx:3-14` does.
  - `SolverPage` passes 1 ref to the panel's "View scorecard" button and to `ScorecardModal`. At phone width the panel can be unmounted, so the ref is empty and `main` gets focus.
- NF3: render the toggle at `ScorecardModal.tsx:173-181` only when the clamped summary overflows (`scrollHeight > clientHeight`, measured after render and on resize), or while expanded. A `clientHeight` of 0 means the layout wasn't measured, so the button shows; that keeps jsdom tests, which have no layout, working. Area B's L58 moves the button under the summary; keep that place. The earlier triage skipped this entry because of jsdom.
- `SolverPage` passes the "View scorecard" ref to the on state's button, the only place it shows (see the AI panel group).

### Inline code (AC-NF5)

- `codeText` (`InlineCode.tsx:36-40`) returns the span text unchanged. Area B's monospace fix edits line 5 of the same file. No `white-space` change (see Out of scope).

## Test notes

- Assertions that change (R-12):
  - `apps/client/src/__tests__/interviewEndControl.test.tsx:131`: the header title becomes "End the interview?" (AC-M16a).
  - `interviewTimerEdgeCases.test.tsx:44`: the new range message (AC-L49).
  - `interviewerPanel.test.tsx:42-44`: Start calls the request callback, not `onToggle(true)` (AC-M20c).
  - `solverPhoneLayoutEdgeCases.test.tsx:249` matches "AI interviewer1" as a substring. It keeps passing when the hidden text comes after the badge. If the markup changes that order, it changes under AC-L55a.
- Assertions that stay: `interviewEndControl.test.tsx:177-201` (the `wrapped` fixture sets no sync fields, so `isAiSessionOpenInSync` stays false and the header End is still offered), `scorecardView.test.tsx:91-103` (the summary toggle shows when jsdom measures 0), `interviewConfirm.test.tsx:301` and `cleanupC1Solver.test.tsx:486` (the AI panel title), `interviewerPanel.test.tsx:125`, `cleanupC1Solver.test.tsx:651` and `scorecardPolish.test.tsx:408-415` (the candidate's compiling text), `scorecardModal.test.tsx:32` ("Scored on Two Sum · 15 min 0 s" still matches `/Two Sum · 15 min/`), `interviewConfirm.test.tsx:358-392` (the tab name still starts with "AI interviewer"), `apps/server/src/__tests__/integration/interviewerHandler.test.ts:483` (the Collaboration text), and `apps/server/src/__tests__/integration/interviewTimer.test.ts:407` (a pick after the end keeps the end).
- `apps/server/src/lib/__tests__/stateVersionEmits.test.ts` fails if a new event is sent without `emitVersioned`.
- No e2e spec depends on the changed text or controls. `e2e/tests/60-interview-mode.spec.ts` doesn't use End, Start or the target.
- Server criteria (M16c, M17a, M17b, L50a, XF5, NF1, NF2, M18a, M18b): server integration tests in an interview room, in the style of `interviewTimer.test.ts`, plus unit tests for `interviewerRoom`, `Room`, `interviewerState` and `agentScorecard`. The existing AI unit and supervisor fixtures use Collaboration rooms, so M17 and M18 need an interview room fixture. AC-XF1a also needs a server test for its no-scorecard half.
- Notices (M16d, L50b, L51a): socket binding or page tests with the mock socket. Each one also checks that a room state with the same change gives no notice (R-13). L51a uses fake timers.
- Focus (L53a, L53b, M20d, XF3): Testing Library with user-event, checking `document.activeElement` after the state change.
- Panel and confirms (M17c, M20a to M20d, L54, XF2, XF4, NF4) and announcements (M19, L55): component tests at the `SolverPage` and room shell boundary, with mocked `matchMedia` on both sides of 768 px.
- Playwright: AC-M20e at 768 px and 375 px, and AC-NF3 with a short and a long summary. Both need the AI interviewer on in e2e (see Design). AC-M16e extends b03's AC-H3f spec with the ended state at every AC-H3f width.
- Turn off and the scorecard (AC-M20b): reducer tests that an applied versioned off state, from `interviewer:state` or from room state, clears `latestScorecard` and an open `scorecard`, and a page test that both pages lose "View scorecard".
- AC-XF1b: reducer and page tests with the sync applied before and after the phase, and a test that the `wrapped` fixture with no sync still offers the header End.
- AC-M17b's failed-scorecard case: an agent unit test in an interview room after the end: a failed scorecard, a pick, no greeting, and End scores the armed problem.
- AC-NF5: a component test next to `inlineCode.test.tsx` that a span with a space on each side, and a span of 2 spaces between words, keep every space in the `code` element's text. No existing assertion covers the dropped spaces.
