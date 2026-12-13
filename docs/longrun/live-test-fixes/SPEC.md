# Spec: live-test-fixes

## Outcome

CodeShare gets the fixes from the live test of the release that followed `ux-fixes`: 81 findings from the test, the further defects that the code investigation found, and the review findings from `ux-fixes` that were still open. The server stops sending a problem's solution to a client before the interviewer shows it. Leave room frees the seat at once, the room header fits at every width, a reload brings back hints, the shown solution, the AI chat and the scorecard, and the Status page says so when the code runner is down. No feature is added beyond the listed fixes.

## Acceptance criteria

A criterion keeps the id of its finding: `AC-H..`, `AC-M..` and `AC-L..` come from the live test, `AC-X<area>..` from the code investigation, and `AC-N<area>..` from the earlier job's open review findings. Criteria named `AC-F..` and `AC-D..` belong to the earlier spec, `docs/longrun/ux-fixes/SPEC.md`. They still hold unless a criterion here says it replaces or amends one.

"Notice" means the overlay notice from AC-F56. "Announced" means the text reaches a screen reader through a live region or `role="alert"`. "Browser test" means a Playwright test in `e2e/tests`.

### Solution privacy, state after a reload, and hints

Covers handoff findings M3, M4, M5, M8, M9, L29, L30, L37, L38, L52 and L57, the extra defects XD1 to XD11 of investigation D, the scorecard on rejoin, and the open entries of the minor-findings sections t02-notices, t06-server-room-events, t14-interview-confirm, t10c-e2e-run-result, t24-solver-controls, c2-cleanup and d1-notice-bottom.

### Solution privacy (top priority)

- **AC-XD1a.** In an interview room, until the interviewer confirms Show solution for the current problem, no socket event, room state or HTTP response that a client receives contains the problem's solution text. This covers the `problem:loaded` of a pick, a switch and an import, the `problem:loaded` that a join, reload or reconnect gets, and `GET /api/problems/:id`.
- **AC-XD1b.** The `problem` object in every `problem:loaded`, and the body of `GET /api/problems/:id`, carry `hasSolution: boolean`. It's true when the stored problem has a non-empty solution, else false. Neither has a `solution` key. Only a join's `problem:loaded` can carry a top-level `solution` (AC-M4a).
- **AC-XD1c.** In a Collaboration room the solution text never reaches a client. Show solution isn't shown, and the server refuses `solution:reveal` with "Solutions can only be revealed in interview mode." as today. No event, room state or response in that room carries the text at any time.
- **AC-XD1d.** The interviewer's Show solution button reads `hasSolution`. It's enabled only when a problem is picked, the client is connected, no run is in progress and `hasSolution` is true. With `hasSolution` false it stays disabled with the tooltip "No solution available for imported problems."
- **AC-XD1e.** Checked in a browser test (Playwright). With 2 people in an interview room, a recorder of every WebSocket frame and HTTP response body on both pages finds no copy of the picked problem's full stored solution string, as it appears JSON-encoded in a frame or body, from room creation through the pick and a reload of each page. After the interviewer confirms Show solution, both pages show the text. In a Collaboration room the recorder finds no copy of that string after a pick and a reload.

### Shown solution

- **AC-M4a.** After the interviewer confirms Show solution, the server sends `solution:revealed` with the text to the room once, every later room state carries `isSolutionShown: true`, and the `problem:loaded` that a join, reload or reconnect gets carries the text in its `solution` field. This holds for the interviewer, the candidate and a person who takes a free seat later.
- **AC-M4b.** After a reload, either role sees the Solution section with the text, and no notice shows (R-13).
- **AC-M4c.** A switch or a new pick hides the solution again for everyone. Room state carries `isSolutionShown: false`, the Solution section goes away, and the new problem's text isn't sent until it's shown.
- **AC-L52a.** Once the solution is shown, the interviewer's button is disabled and reads "Solution shown", also after a reload. A Show solution confirm that is open when the solution becomes shown closes.
- **AC-L52b.** A second `solution:reveal` for the problem already shown sends `solution:revealed` with the text to the requester only and nothing to the others, so nobody gets a second notice.
- **AC-XD6.** The notice "The interviewer showed the solution" shows only to the candidate. The interviewer gets no notice.
- **AC-XD7.** A refused reveal answers the requester with `event:rejected` for `solution:reveal` and the same text as today: "Solutions can only be revealed in interview mode.", "Select a problem first.", "The problem changed. Show the solution again.", "Problem not found.", "No solution available for this problem." or "Failed to reveal solution. Please try again.". A reveal never sends `hint:error`.

### Hints

- **AC-M3a.** Every room state carries `hintTexts`: the text of each hint delivered for the current problem, in delivery order. A switch or a new pick empties it.
- **AC-M3b.** After a reload, a reconnect or a late join, the Problem panel shows every delivered hint and the same "Hints remaining: N/M" as before. Request Hint stays disabled when no hints are left. Nothing is announced, no notice shows and the tab doesn't move (R-13).
- **AC-M3c.** The Problem panel shows every delivered hint in order, each under its label "Hint 1", "Hint 2" and so on. A new hint is added under the earlier ones, which stay.
- **AC-XD2.** An AI hint that streams after a delivered hint streams in its own block, under the next label, and never adds text to an earlier hint.
- **AC-XD3a.** When an AI hint stream ends with `hint:error` (for example "Generated hint was blocked by the output policy."), the streamed text goes away for both people, and only the delivered hints show.
- **AC-XD3b.** The `hint:chunk` texts of 1 AI hint add up to at most the configured maximum hint length (`MAX_LLM_HINT_CHARS`).
- **AC-M9a.** Amends AC-D3: below 768 px, when a hint is delivered or starts streaming, the Solver brings the Problem tab forward for both people. A stored hint (1 `hint:done` with no chunk before it) moves the tab when it arrives, also when a newer room state arrived first. An AI hint moves it at its first chunk and not again at its end. This also closes the d1-notice-bottom minor finding.
- **AC-M9b.** A room state that carries a higher hint count or new hint texts (a join, reload or reconnect) never moves the tab.
- **AC-M9c.** A hint delivered by a live `hint:done` is announced once, with its label, through a polite live region that is mounted and not hidden before the text arrives, at every width and on every Solver tab. Hints that arrive in room state aren't announced. Checked in a browser test (Playwright) at 375 px wide with the Code tab shown: the region holding the announcement is visible to assistive technology (no hidden ancestor) when the hint text is added.

### AI chat and scorecard on rejoin

- **AC-M5a.** When a person joins a room with the AI interviewer on (a reload, a reconnect or a new person in a free seat), the server sends the room's chat to that socket only. The AI tab then shows the earlier messages of the current problem for both roles, and "Earlier messages hidden" when other problems have messages (AC-F76). This adds the join replay that an earlier review assumed (extra defect 11).
- **AC-M5b.** After the AI session ended (End or a solved problem), a reload still shows the chat.
- **AC-M5c.** A join in a room with the AI off gets no chat.
- **AC-M5d.** The replayed chat raises no unread badge, makes no notice and isn't announced. A message that arrived live after the page's own `user:joined` and before the replay stays, and no message shows twice. A replay older than the room state that last turned the AI on or off doesn't apply.
- **AC-M5e.** When the chat can't be read on a join (a store error or an invalid stored state), the server logs it and the join still completes with the room state and the problem. When the problem can't be loaded on a join, the chat is still sent. Checked with the memory store and with Redis.
- **AC-XD8.** After a reload, the AI tab shows the phase the server holds: "Discussing approach" before coding starts, "Coding" during coding, and "Interview complete" after the session ended or while a scorecard is made. While a switch waits for the next AI session (room state says the session isn't ended and no scorecard is pending, and the next session hasn't saved its state), a reload shows "Interview complete" and offers no End, as AC-XF1b says.
- **AC-M5f.** Replaces the reload exception of AC-F10. When a scorecard was sent in the room, a person who reloads or joins while the AI is on sees "View scorecard" in the AI tab, and it opens the room's last scorecard. The dialog doesn't open by itself. The scorecard's content and labels are area F's.
- **AC-M5g.** The last scorecard stays stored when a later AI session starts in the room, and a newer scorecard replaces it. Turning the AI off removes the chat and the scorecard from what a join gets. A join after that never gets the chat or the scorecard from before the Turn off, also after the AI is turned on again, so a reload shows no "View scorecard" for it. A page that reconnects without a reload also drops them: on its own `user:joined`, the client clears the chat and the last scorecard, and an open scorecard dialog closes. The history then brings back only what belongs to the room's current session, so after an ordinary reconnect "View scorecard" still opens the room's last scorecard.
- **AC-M5h.** The stored AI chat and the last scorecard live as long as the room. While an instance holds the room (a socket or an editor connection), the keep-alive that refreshes the room in the store also refreshes the AI interviewer's stored state. A join 2 hours after the AI's last save, in a room that stayed in use, still gets the chat (AC-M5b) and the scorecard (AC-M5f). A failed refresh is logged and tried again at the next interval, and it never stops the room's own refresh. Checked with a server test on the Redis store with a short expiry.

### Hint denial and room errors

- **AC-M8a.** `hint:denied` carries `reason: "declined"` when the partner pressed Deny, and `reason: "expired"` when nobody answered in time. A timeout that a late Approve, a late Deny or a new request resolves also sends `"expired"`.
- **AC-M8b.** The requester sees an info notice in the polite region that goes away after 6 seconds. The text is "Your partner declined the hint." for `"declined"`, and "Your partner didn't answer in N seconds. You can ask again." for `"expired"`, where N comes from AC-XD9 (30 with the default setting, "1 second" when N is 1). A denial with no valid reason shows the declined text.
- **AC-M8c.** A denial shows no error notice, nothing in the `role="alert"` region and nothing in Results. The pending request still clears for the requester.
- **AC-XD5.** Results shows only run errors: the text of the last `execution:error` that isn't a runner error, the text of an `event:rejected` for `code:run` or `code:submit`, and the runner view of AC-F8. A hint, test case, problem, solution, interviewer or other rejected-event error never shows in Results. A run error still also shows as an alert notice, as today.
- **AC-ND2.** Dismissing the room error notice doesn't remove a run error from Results. The run error clears on the next run start or result, or when the problem changes.
- **AC-XD4.** A room state sent for an unrelated change (the partner's hint request, an AI toggle, a timer target change) doesn't clear the room error notice. The notice still clears when it's dismissed, on the events that clear it today (run start, run result, an added test case, a real pick, a join retry), and when this client's own join completes after a reconnect.
- **AC-XD9.** The `user:joined` that the joining user gets carries `hintConsentSeconds`: the server's hint consent window (`ROOM_HINT_CONSENT_MS`) in whole seconds, rounded up. The expired notice (AC-M8b) and the Help guide (AC-L29a) use it. A missing or invalid value counts as 30. The `user:joined` sent to the other people doesn't carry it.

### Hint request wait

- **AC-L37a.** While a hint request is pending, every room state carries `hintRequestExpiresInMs`, the time left in milliseconds measured when the state is sent, and `hint:pending` carries `expiresInMs`. With no request pending, room state has no such field.
- **AC-L37b.** The requester sees "Waiting for partner's approval. N s left." and the partner's card reads "Your partner wants a hint. N s left.". N counts down each second from the server's value and stops at 0. It also starts from a room state that carries a pending request, such as the one sent when the request opens.
- **AC-L37c.** The requester's sentence "Waiting for partner's approval." appears inside a polite status region that is mounted before the request starts, so it's announced once. The seconds left aren't inside a live region, so they aren't announced each second. Both sit on the hint area's 1 status line from AC-L39a.
- **AC-L38a.** Amends AC-F37: the request notice no longer goes away after 6 seconds. When the partner's request arrives as a live `hint:pending`, the partner sees the notice "<name> requested a hint" with a "Review" button, on the Problems page and on every Solver tab. It stays while that request is pending and goes away when the request is approved, denied, expired or cancelled. It's announced once per request and never to the requester. A reload doesn't bring it back (R-13), and the consent card still shows after a reconnect while the request is still pending.
- **AC-L38b.** Review opens the Solver if needed, shows the Problem panel (the Problem tab below 768 px; a collapsed Problem panel opens at 768 px and wider) and moves focus to Approve.

### Help guide and copy

- **AC-L29a.** Amends AC-F47. The Help guide's hint text reads: "In Collaboration, when your partner is in the room, a hint needs both of you: one asks and the other has N seconds to approve. Alone, you get the hint at once. Easy problems allow 1, medium 2 and hard 3. Interview rooms have no hints." N comes from AC-XD9, and the 3 limits come from the shared constant as today.
- **AC-L29b.** Amends AC-F47. The Help guide has an "AI interviewer" section with the text: "Every room has an AI interviewer. It watches the code, asks questions and gives a scorecard when you end it. In Collaboration either of you can start or end it. In Interview only the interviewer can."
- **AC-L29c.** The Run button's tooltip reads "Run the visible tests and your test cases (<shortcut>)", with the platform's shortcut as today. The running text of AC-F57 stays "running visible tests...".
- **AC-L30a.** Amends AC-F5: below 768 px, the bottom bar has the "AI interviewer" button with its unread badge in every room, Collaboration included.
- **AC-L30b.** Amends AC-F61 (also extra defect 10): in a Collaboration room, the AI tab's off-state text speaks to both peers: "The AI interviewer watches your code as you type, asks the questions a real interviewer would, and scores the session when you end it." This task doesn't change the interview room texts.
- **AC-L57.** Amends AC-F28. The switch dialog's title and button don't change. Its text depends on the room. Collaboration: "This resets the shared code, test cases and hints for both of you." Interview: "This resets the shared code and test cases for both of you.", followed by "The timer keeps running." while the interview timer runs (started and not ended). When the AI interviewer is on, the text ends with "The AI interviewer starts again on the new problem." In an interview room that line shows only before the interview ended.

### Test guard

- **AC-ND1.** The focus ring guard test (`apps/client/src/__tests__/cleanupC2FocusOutline.test.ts`) also flags `outline-none`, `outline-hidden` and `outline-0` behind any variant prefix, such as `group-hover/item:`, `data-[state=open]:`, `[&>input]:` and `aria-invalid:`, and with the important modifier before or after the utility (`!outline-none`, `outline-none!`). Its self-check has a sample of each form.

### Joining, leaving and presence

"Notice" and "announced" mean what they mean in the earlier spec. "In place of the room" means the page shows no room header, no waiting banner, no "Reconnecting to the room..." banner, no problem list and no "Joining room...".

### Leave and the seat (H2, X6, X7)

- **AC-H2a.** When a person presses Leave room and the server acks it with `{ ok: true }`, their seat is free at once. `GET /api/rooms/:code` returns a `userCount` 1 lower, and the Join page and Home don't say the room is full.
- **AC-H2b.** Right after a Leave, the person who left can join again from any tab, browser or device, or a new person can join (the Leave frees 1 seat). Each one joins as a new user. The Leave dialog keeps the text "You can come back with the invite link while the room is open.", which is now true.
- **AC-H2c.** After a Leave, the person who stays gets "Blair left the room" once (AC-F77) and a new Yjs token. The old Yjs token no longer opens an editor connection.
- **AC-H2d.** From the moment the server starts to record a leave, every event from the leaver's socket other than `room:leave` is dropped with no reply. The server doesn't seat the leaver again, doesn't send "Your connection to the room was reset. Reconnecting...", and doesn't close the transport. When the leave fails (AC-H2j), the socket's events work again.
- **AC-H2e.** A disconnect without Leave room (a reload, a network drop, a closed tab, browser Back) still holds the seat for the full grace period, and the same tab takes the seat back with its token.
- **AC-H2f.** When the last person in a room presses Leave room, the room stays open. Room info returns `exists: true` and `userCount: 0`, and anyone with the link can join. The idle cleanup removes the room no earlier than `ROOM_IDLE_TTL_MS` (30 minutes by default) after the leave.
- **AC-H2g.** A room that an older release stored with a user marked as left (`hasLeft: true`) still frees that seat when the grace period ends, with no second "left the room" notice.
- **AC-H2h.** When the person who asked for a pending hint, or the person who has to approve it, presses Leave room, the request is cleared at the leave. A requester who stays gets "The other participant left before answering. Request the hint again." and can ask again.
- **AC-H2i.** After the client sends the leave, its socket doesn't reconnect and sends no new join until the leave's answer arrives. After `{ ok: false }` (AC-XA7), it reconnects as usual.
- **AC-H2j.** Every `room:leave` gets an ack, also from a socket with no seat. The server acks `{ ok: true }` after it removes the user seated on this socket, or when this socket's leave was already recorded. It acks `{ ok: false }` when no user is seated on this socket (for example, the join after a reconnect hasn't completed), when the socket has no room, or when the room store fails. A failed leave changes nothing in the room.
- **AC-H2k.** Leave room while the page is disconnected ("Reconnecting to the room..." shows) goes Home at once and sends nothing. The seat is held for the grace period, as after a disconnect, and the same tab can take it back with its tokens (AC-XA5).
- **AC-H2l.** Work that the leaver started before the Leave keeps going and reaches the people still in the room. A run the leaver started finishes and its result reaches the room. Until it ends, the room state still names the leaver as the run's starter (`executionStartedBy`), which the refusal text of AC-L43a (area C) uses.
- **AC-XA6.** A host alone in a room presses Leave room, then opens the invite link in a new tab. The header lists the host once, with no second entry marked offline, and a partner can still join.
- **AC-XA7.** When the server answers a leave with `{ ok: false }`, the page stays in the room and shows the alert notice "Couldn't leave the room. Try again.", and Leave room works again. When the page's own join hadn't completed, it sends the join again. When no answer comes within 2 seconds, the page goes Home as it does now.

### Presence in the room (M13, L26, L27, X5)

- **AC-M13a.** When `user:departed` arrives, the header stops listing that person. A person who comes back after a departure shows once, with no second entry marked offline.
- **AC-M13b.** A `user:departed` doesn't remove a user that a newer event (a higher `stateVersion`) added again with the same user id. A room sync older than the departure doesn't bring the departed person back. A departure with no `stateVersion` removes the person.
- **AC-M13c.** A partner who disconnects without leaving stays listed and marked offline (AC-F36, as area B amends it) until `user:departed` arrives. Tests check the full header's presence dot name, "<name> offline", or the menu header's avatar name (AC-H3c), such as "<name>, offline".
- **AC-M13d.** After the partner's Leave, a reload by the person who stays doesn't list the person who left, because the server's room state no longer has them.
- **AC-L26a.** The `user:joined` sent to the others carries `isArrival: true` when the person takes a new seat, and `isArrival: false` when a seated person reconnects with their token. The field is optional, and a missing value counts as false.
- **AC-L26b.** When `user:joined` arrives with `isArrival: true` and isn't older than the current users list, the others get the polite notice "Blair joined the room" once. A reload or reconnect of the partner, the person's own join and a room sync give no notice (R-13). The name is checked with the display name rules and rendered as text (R-11).
- **AC-L27.** The waiting banner shows only while no partner holds a seat: with 1 person in the room, and again after `user:departed` removes the partner. It doesn't show while the partner is seated but offline (a reload or a short drop), so the Solver doesn't move down. Amends AC-F7 and AC-F50: "waits alone" means that no partner holds a seat.
- **AC-XA5.** The reconnect token and the Yjs token are stored per room in the tab. Joining room B in the same tab doesn't replace room A's tokens, so opening room A's session again within its grace period takes back the same seat (same user id). A leave acked with `{ ok: true }` removes that room's tokens. A leave that times out, or that the page couldn't send (AC-H2k), keeps them.

### Failed joins (M11, X1, X2, X9)

Each failure page below puts its text in a `role="alert"` container.

- **AC-M11a.** A join that the server refuses because the room doesn't exist (for example a `/room/<code>/session` link for an unknown code) shows a page in place of the room. It has the heading "Room not found", the text "This room doesn't exist or has closed." and a "Go to Home" link.
- **AC-M11b.** A join refused by the join rate limit shows a page in place of the room. It has the heading "Too many join attempts", the text "Try again in N minutes." built from the refusal's retry time (AC-L2a), and a "Go to Home" link.
- **AC-M11c.** A join refused for any other reason (the room store fails, the seat is lost, or the refusal has no known code) shows a page in place of the room. It has the heading "Couldn't join the room", a Retry button and a "Go to Home" link. Retry sends the join again, and the room shows when that join succeeds.
- **AC-M11d.** After a refusal in AC-M11a to AC-M11c, AC-XA1 or AC-XA2b, the client doesn't reconnect or send another join on its own. A refusal with the code `session_active` after a join with a token still retries as it does now, and its exhausted state keeps the Reload notice.
- **AC-M11e.** Every join refusal from the server carries a code: `room_not_found`, `rate_limited` (with `retryAfterSeconds`) or `join_unavailable` (a store failure, a lost seat or an invalid payload). `session_active` doesn't change. A full room keeps its own `room:full` event (AC-XA1).
- **AC-M11f.** Extends AC-L4 to the failure pages (R-24). When a failure page (AC-M11a to AC-M11c, AC-XA1, AC-XA2b) replaces the room while a control in the room has focus, focus moves to the failure page's heading. Retry on the AC-M11c page moves focus to the top of the page (AC-L4), where it stays when the room shows. When the join or the connection is refused again, focus moves to the new page's Retry button, or to its heading when that page has no Retry. Component tests check `document.activeElement`.
- **AC-XA1.** When the server answers a join with `room:full` (the room filled after the Join page check, or a session link for a full room), the page shows, in place of the room, the heading "This room is full", the text "Ask your partner for a new invite, or create a room." and a "Go to Home" link. Checked in a Playwright test that opens the session link of a full room, because only the real socket.io client shows the endless reconnect.
- **AC-XA2a.** Each socket connection that the server refuses carries a code in the error's `data`: `access_required` (no valid invite session), `rate_limited` (with `retryAfterSeconds`) or `unavailable` (the access check or the connection limit store failed, the origin isn't allowed, or the room code is missing). After the refusal, the real socket.io client reports `active === false`. Checked in a server integration test with the real socket.io client.
- **AC-XA2b.** A connection refused with `rate_limited` shows the AC-M11b page. One refused with `unavailable`, or with no known code, shows the AC-M11c page, where Retry opens a new connection. `access_required` is covered by AC-M12b.
- **AC-XA2c.** A connection failure that the socket client retries by itself (the server can't be reached) still shows "Reconnecting to the room..." and no failure page. The real socket.io client reports `active === true` in that case, checked in the same integration test as AC-XA2a.
- **AC-XA9.** Before the join completes, the header's Share control and the Share dialog show the room code from the link, in lowercase, and never an empty code.
- **AC-NA2.** Before the join completes, the invite link that the Share control sends to `navigator.share` and shows in the Share dialog uses the lowercase room code from the link, never an empty code. (t11-invite-share: the waiting banner is fixed, but the header still gets the empty `state.roomCode`.)

### Access expiry and the invite code page (M12, M15, L2, L3, X3, X10, X11)

- **AC-M12a.** A 401 from a protected API request (room create, the room check on Home and on the Join page, the problem list) shows the invite code page with "Access expired. Enter your invite code again." in place of the page. Home shows no "Failed to join room. Please try again.", and the Join page shows no "Couldn't reach CodeShare". Amends AC-F17: a 401 shows the invite code page.
- **AC-M12b.** A socket connection refused with `access_required` shows the same invite code page and text.
- **AC-M12c.** A 500, a 503, a 429 or a network failure from a protected request never locks the page behind the invite code prompt.
- **AC-M12d.** When the server can't check access (the access store fails), protected HTTP routes answer 503 in place of 401, `GET /api/access/session` answers 503 in place of `authenticated: false`, and the socket connection is refused with `unavailable` in place of `access_required`. The invite code page's own session check then shows the AC-M15b text, not "Access expired".
- **AC-M12e.** When a live socket's access recheck (before an event, or on the recheck timer) can't run because the access store fails, the server sends no `access:required` and doesn't disconnect the socket. The event is refused with `event:rejected` and the text "The room is unavailable right now. Try again shortly.". A `user:join` refusal carries the code `join_unavailable`. A `room:leave` gets the ack `{ ok: false }` and no `event:rejected`. The timer recheck tries again at its next run. An event other than `room:leave` from a socket whose leave is being recorded or is recorded (AC-H2d) is dropped with no reply, also during an access store outage. Only a session that is missing, invalid, expired or revoked sends `access:required`.
- **AC-M15a.** A failed invite code login shows its error in an element with `role="alert"`, which the input names with `aria-describedby`, and the input has `aria-invalid="true"`. A second failure with the same text is announced again. Typing in the input removes the error and both attributes. Extends AC-F16 to the invite code page.
- **AC-M15b.** When the access check can't run, the invite code page shows "We couldn't check your access. Check your connection and press Retry." in a `role="alert"` element, with the Retry button. It replaces "Unable to verify access."
- **AC-M15c.** Extends AC-L4 to the invite code page's Retry (R-24). After Retry on the AC-M15b screen, focus moves to the top of the page (AC-L4) when access is confirmed, and to the new Retry button when the check fails again.
- **AC-L2b.** A rate-limited invite code login shows "Too many attempts. Try again in N minutes." (AC-L2a) and never "Too Many Requests". When a 429 body has no text, the page builds the text from the `retry-after` header. "Invite session limit reached." stays as it is.
- **AC-L3.** The invite code page's locked and unavailable screens show "CodeShare" in the top bar in place of "CS", and a footer with links to Privacy (`/privacy`), Terms (`/terms`) and Status (`/status`), with no Home link. Extends AC-F71 and AC-F80 to the invite code page.
- **AC-XA11.** The invite code input has the visible label "Invite code" above it, in the style of the Home labels. Extends AC-F14 to the invite code page.
- **AC-XA3.** When the problem list fails to load for any reason other than a 401, the Problems page shows "Couldn't load problems." with a Retry button and no status code (R-6). Retry loads the list again.
- **AC-XA12.** Extends AC-L4 to the Problems page's Retry (R-24). After Retry on the AC-XA3 error, focus moves to the search box when the list loads, and to the new Retry button when it fails again.
- **AC-XA10.** A 429 from Create or Join on Home shows the 429 text ("Too many attempts. Try again in N minutes.") in place of "Failed to create room. Please try again." or "Failed to join room. Please try again."
- **AC-XA13.** Extends AC-XA10 to the Join page. A 429 from the Join page's room check shows the heading "Couldn't check the room" and the 429 text ("Too many attempts. Try again in N minutes."), with the screen's Retry button and its link to Home, in place of "Couldn't reach CodeShare" and "Check your connection and try again.".

### Rate limit text (L2, X4)

- **AC-L2a.** 1 shared function turns a wait in seconds into "Try again in N minutes.". N is rounded up to whole minutes and is at least 1, and 1 is singular. 1 s and 60 s give "Try again in 1 minute.", 61 s gives "Try again in 2 minutes.", 948 s gives "Try again in 16 minutes.", and 3600 s gives "Try again in 60 minutes.".
- **AC-L2c.** Every server message that gives a wait uses AC-L2a in place of "Try again in Ns." and keeps its own first sentence. This covers join attempts, websocket connections, executions, hint requests, the busy AI hint service, import attempts, the busy import service, editor resets and interviewer actions. Example: "Too many join attempts. Try again in 16 minutes." The runner error of AC-F8 ("... Try again in a minute.") and "The room is unavailable right now. Try again shortly." don't change.
- **AC-XA4.** The `error` and `message` of an HTTP 429 body read "Too many attempts. Try again in N minutes." (AC-L2a, from the limit's remaining time). No 429 body says "Too Many Requests", "minutes seconds" or a count of seconds.

### Home, the Join page and wording (M14, L5, L6, L7, X8)

- **AC-M14a.** The Room code field accepts a pasted invite link. A link with a `/room/<code>` path fills the field with the code, with or without `https://`, with a trailing slash, a longer path, a query or a fragment, in any case. Example: `https://codeshare.example.com/room/ZZQ-ZZQ/session?x=1` gives `zzq-zzq`. The field doesn't cut pasted text to 7 characters. This is checked in a Playwright test, because jsdom doesn't apply `maxLength` to a paste the way a browser does.
- **AC-M14b.** A code with spaces or capitals, such as " S6F-IVX ", is accepted as `s6f-ivx`.
- **AC-M14c.** A pasted link with no `/room/<code>` path never fills a code built from the link's letters. A host name with code-like letters and digits, such as `https://codeshare-abc234xyz.example.com/`, gives no code, and submit shows "Enter the room code, like abc-xyz."
- **AC-M14d.** An empty or incomplete code gives "Enter the room code, like abc-xyz." under the field. It replaces "Enter the 6-character room code."
- **AC-L5.** Each Home tab's `aria-controls` names an element in the page with `role="tabpanel"`, labelled by that tab. The panel of the tab that isn't selected has the `hidden` attribute. Amends AC-F73: both panels are in the page.
- **AC-L6.** Browser Back from a room stays a temporary disconnect: it asks nothing, the seat is held for the grace period, and Forward in the same tab takes the seat back. The Help guide says so: "Browser Back counts as a short disconnect. Your seat is held for a few minutes, and Forward in the same tab takes you back." The line gives no number of minutes and doesn't mention the invite link.
- **AC-L7a.** A field error that is a full sentence ends with a period: "Enter a display name." on Home and on the Join page. Amends AC-F72.
- **AC-L7b.** Every link back to Home reads "Go to Home": on the Join page's "Couldn't reach CodeShare", "Room not found" and full-room screens, in the room-closed banner, and on the Not found page.
- **AC-L7c.** The Status link reads "Status" everywhere: in Home's footer in place of "System status", in the shared footer and on the invite code page. The Status page heading reads "Status" in place of "System Status".
- **AC-L7d.** The Join page heading is "Join room", and no Join page screen shows the "Join Session" kicker.
- **AC-L7e.** The interview mode is named "Interview" everywhere in the client: Home's mode option, the Join page's mode line ("Interview room"), the header and the Help guide. No client text says "Mock Interview" or "Mock interviews".
- **AC-L7f.** Titles, buttons and labels use sentence case. These change:
  - Share dialog: "Share Room" to "Share room", "Room Code" to "Room code", "Shareable Link" to "Shareable link".
  - Home tabs and buttons: "Create Room" to "Create room", "Join Room" to "Join room".
  - Import dialog title and button: "Import Problem" to "Import problem".
  - Test case panel and the Solver results tab: "Test Cases" to "Test cases", "Custom Test Cases" to "Custom test cases", "Add Test Case" to "Add test case", "Expected Output" to "Expected output", also in "Expected output must be valid JSON.".
  - Results panel: "Console Output" to "Console output".
  - Hint button: "Request Hint" to "Request hint". Amends the button name in AC-F45.
  - Scorecard dialog: "Interview Scorecard" to "Interview scorecard".
- **AC-L7g.** A full room gives a next step. The Join page shows the heading "This room is full", the text "Ask your partner for a new invite, or create a room." and a "Go to Home" link, in place of "2/2 users". Home's Join tab shows "This room is full. Ask your partner for a new invite, or create a room." under the code field, in place of "Room is full."
- **AC-XA8.** The unused `ProblemSelector` component and its test are removed, and no client source contains "Switch Problem?".
- **AC-NA1.** When the person cancels the browser's share sheet, no error text and no copy dialog show. (t11-invite-share: the existing test only checks that no alert shows.)

### Focus after a page change (L4)

- **AC-L4.** When a page change removes the focused control, focus moves to the top of the page, so the next Tab reaches "Skip to content". This covers a correct invite code, "Go to Home" on the Not found page, and Retry on the Join page. When the focused control still exists after a route change, focus stays where it is. The Tab order is checked in a Playwright test, because jsdom doesn't keep the browser's focus starting point. Component tests check that focus isn't on `body`.

### Code runner, run limits, Status and fonts

Area C covers the Judge0 client and its circuit breaker, the room's run limit, the Status page and `/api/status`, `/api/ready`, the Content Security Policy and the fonts, and the Privacy page text. "Runner error" means the fixed text from AC-F8: "The code runner isn't available right now. Your code is safe. Try again in a minute."

### Code runner errors (H1, code side)

- **AC-H1a.** When Judge0 answers a run with 401 or 403, the server's log entry for the failed run (`execution_failed`) has `error_type: "auth_rejected"`, `status_code`, and `provider_message`. `provider_message` holds at most the first 200 characters of the response body, with line breaks removed and any copy of the API key replaced by `[redacted]`. A 429 gets `error_type: "rate_limited"` in the same way. Every other answer that isn't 2xx keeps `error_type: "http_error"` and also gets `provider_message`. The client still gets only the runner error, with no provider name, status code or provider message (R-6).
- **AC-H1b.** When the server starts, it sends 1 key check to Judge0: `GET {JUDGE0_API_URL}/about` with the same headers as a run, outside the circuit breaker, with the run request timeout. It logs `judge0_key_check` with `result: "ok"` for a 2xx answer, `result: "rejected"` at error level for 401 or 403 (with `status_code` and `provider_message`), and `result: "failed"` at warning level for anything else. The check doesn't delay startup, doesn't count as a breaker success or failure, doesn't use a daily run, and doesn't change the `/api/ready` answer. It never throws or rejects: an error in the request ends as `result: "failed"`, and a failed state write is logged and dropped. With `NODE_ENV=development` the server sends no key check, so local restarts don't use the provider plan's quota.

### The room's run limit (M1)

- **AC-M1a.** A Run or Submit that ends with the runner error doesn't count toward the room's run limit: the room's `submissionsUsed` is the same after it as before it. This covers Judge0 answers that aren't 2xx (401, 403, 429, 5xx), a network failure, a timeout, a response in the wrong shape, an open breaker, a Judge0 internal status (13 or higher), harness output that can't be read, and a claim renewal that failed in the room store. Results of the user's code (pass, fail, compile error, runtime error, time limit, output limit) still count 1. A run that lost its claim to a newer run still counts 1, as now. With a room limit of N, N + 1 runs in a row that each end with the runner error are all accepted. The room run is given back in the same room store write that ends the run. So when that write fails, or the instance stops during the run and the claim goes stale, the room run isn't given back. A run that ended because a claim renewal failed in the room store is given back only when the later end write succeeds.
- **AC-M1b.** While the Judge0 breaker on the instance would refuse the call (it's open, or it's half open and its 1 trial call is running, AC-XC4), a Run or Submit ends with the runner error at once. Judge0 isn't called, and none of the site's daily runs (`JUDGE0_DAILY_LIMIT`) is used.

### Status page and `/api/status` (M2)

- **AC-M2a.** The Status page headline reads "All systems operational" only when every reported service badge reads "Operational". It reads "Partial degradation" when any badge reads "Recovering" or "Outage". A known service shown as "Not configured" doesn't change the headline.
- **AC-M2b.** A service badge reads "Outage" when its dependency has `available: false`, whatever its circuit state. It reads "Recovering" when the dependency is available and half open, and "Operational" when it's available and closed. The "Server details" list still shows each raw circuit state.
- **AC-M2c.** `GET /api/status` returns `status: "degraded"` when any reported dependency has `available: false` or `circuitState: "half_open"`, and `status: "ok"` otherwise.
- **AC-M2d.** After Judge0 answers a run or the startup key check with 401 or 403 on any server instance, `GET /api/status` on every instance that uses the same state store returns the `judge0` dependency with `available: false`. Its `circuitState` still shows the answering instance's own breaker. This lasts until a Judge0 call or a key check on any instance gets a 2xx answer. With `STATE_STORE=redis`, the state is shared through Redis (checked with 2 store clients on 1 Redis). With `STATE_STORE=memory` (local development and tests), it's kept in the process, which is right for the 1 instance that memory mode supports. When the shared state can't be read, `/api/status` still answers 200 and uses the instance's breaker alone. A 429, a 5xx or a timeout doesn't set this state; the breaker handles those as now. Each instance writes the state after each 2xx, 401 or 403 answer, and the last write wins.
- **AC-M2e.** `GET /api/status` returns in `current.executionsToday` the number of runs that used one of the site's daily runs since 00:00 UTC. It's the same counter that `JUDGE0_DAILY_LIMIT` checks, so every instance that shares the state store returns the same number. Runs refused before the daily run is used (an open breaker, a room or IP limit, code that is too large) and the startup key check aren't counted. When the counter can't be read, the field is 0, the route still answers 200, and the server logs a warning.
- **AC-M2f.** The Status page tile that read "Executions today" reads "Runs today" and shows `current.executionsToday`. The other run texts on the page say what they count: the chart "Executions per minute (24h)" reads "Completed runs per minute (24h)" and its series name "executions" reads "completed runs", "Code execution latency (24h)" reads "Run latency (24h)", its empty text reads "No runs recorded yet. Run some code to see latency here.", and the line under it ends "across N completed runs".

### Fonts (L1)

- **AC-L1a.** The site hosts its own fonts. Space Grotesk 400 and 500 and JetBrains Mono 400 and 500 are woff2 files served from the site's own origin. `index.css` declares them with `@font-face` rules that use `font-display: swap`. `index.html` has no link to `fonts.googleapis.com` or `fonts.gstatic.com`. A browser test (Playwright) checks that each of the 4 faces loads from the page's own origin and that the page sends no request to either Google origin.
- **AC-L1b.** The Privacy page no longer has the line "Pages request fonts from Google Fonts, which sends your IP address to Google."

### Problem text during a run (L39)

- **AC-L39a.** In a Collaboration room, the Problem panel's hint area has 1 status line that is always in the page: before, during and after a run, and in every hint state. Only its text changes: the waiting text while the person's own hint request waits, "All hints used" when no hints are left, "Finish the current execution before requesting a hint." during a run while hints remain (AC-F55 texts kept), and no text otherwise.
- **AC-L39b.** At 1280 by 800, the top of the problem description stays at the same position when a run starts and when it ends. A Playwright test checks this with the Judge0 stub set to answer after a delay.

### Second run while a run is active (L43)

- **AC-L43a.** When a person presses Run or Submit while another run in the room is active, the refusal names the person who started that run: "Alex is already running the code." when Alex pressed Run, and "Alex is already submitting the code." when Alex pressed Submit. This text is used both when the auth middleware refuses the event (`event:rejected`) and when 2 presses race for the run and the claim refuses the later one (`execution:error`). When the room doesn't know who started the run, the text stays "Execution already in progress."
- **AC-L43b.** In the race case, the refused person has the running state from the time the starter's `execution:started` reaches them until the other run ends: their Run and Submit are disabled, and their Results show "Alex is running visible tests..." (AC-F57). The server sends this refusal only to the refused person, with `isRunStillActive: true`. Across instances the refusal can arrive first; their Results then show the refusal text until `execution:started` arrives, and that `execution:started` still applies.

### Extra defects

- **AC-XC3.** Every circuit breaker (code runner, AI hints, AI interviewer) logs each state change as `circuit_state_changed` with `dependency`, `from_state` and `to_state`, at warning level when it opens and at info level otherwise. Each change sets the `circuit_state_<dependency>` gauge, and `circuit_breaker_trips_total` in `GET /metrics` goes up by 1 each time a breaker opens.
- **AC-XC4.** A half open breaker lets 1 trial call through. Calls made while the trial runs fail at once with the circuit-open error and aren't sent. The trial's success closes the breaker, and its failure opens it again.
- **AC-XC8.** `/api/ready` answers 200 while the Judge0 breaker is open or the runner rejects calls (AC-M2d), when no other check fails, and its body's `status` is `"ok"`. Its `judge0` field still shows the circuit state. `/api/health` keeps reporting `status: "degraded"` while the Judge0 breaker is open, as now.
- **AC-XC10.** The Privacy page says where rooms are kept:
  - The "Rooms and code" section reads: "Rooms and the code typed in them are kept in Redis Cloud, a hosted database service, so a server restart doesn't end a room. By default, a room and everything in it are deleted within about 1 hour after the last person leaves. A room that no one joins is deleted within about 1 hour after it's created. CodeShare doesn't keep your code after the room is deleted."
  - In "No accounts", the sentence "The server keeps it in memory with the room and doesn't save it to the database." becomes "The server keeps it with the room until the room is deleted."
  - "Third-party services" lists: "Rooms, with your display name and code, are kept in Redis Cloud, a hosted database service."
  - No sentence on the page says rooms are only in server memory or that a restart ends every room.
- **AC-XC11.** A test fails when `apps/client/index.html` or `apps/client/src/index.css` loads a resource (stylesheet, font, image or script) from an origin that the server's Content Security Policy doesn't allow for that kind of resource. Text inside a `data:` URL isn't treated as an origin. The test runs with the server unit tests in CI.

### Room header, layout and control sizes

Area B covers the handoff findings H3, L8, L13, L14, L16, L17, L20, L21, L22, L23, L24, L25, L28, L41, L47, L48 and L58, the extra defects E1 to E7 of investigation B (ids `XB1` to `XB7`), and the still-open entries of the minor-findings sections t05-base-styles, t01-dialog-base, t22-home-copy, t20-problem-filters, t13-timer and t28-browser-tests.

"Menu header" means the compact room header with the "Room menu" button. "Full header" means the header with every control in the bar. "Avatar" means the circle with a person's initial from AC-H3c.

### Room header (H3)

- **AC-H3a.** Replaces AC-F6. The room uses the menu header below 840 px in Collaboration rooms and below 1280 px in interview rooms. At those widths and wider it uses the full header. The menu header shows the CodeShare link, Share with the room code, the timer and target in interview rooms, an avatar for each person, "Reconnecting..." while disconnected at 640 px and wider (below 640 px, the "Reconnecting to the room..." banner says it), and the "Room menu" button. The menu holds everything else: the mode label as its first line, the people list (AC-H3d), the view toggle ("Problems" or "Back to Solver"), "Add target" or "Change target", "End interview", "Leave room" and "Help". AC-F7, AC-F20, AC-F21 and AC-F47 hold in both headers. AC-F59 holds through the menu's first line in the menu header. Checked with a mocked `matchMedia` at 639, 640, 839, 840, 1279 and 1280 px for each room type, and in Playwright through AC-H3f.
- **AC-H3b.** In interview rooms below 640 px, the room code text next to Share is hidden. The Share button keeps the accessible name "Share room abc-xyz". Below 350 px, the target text is visually hidden, and screen readers still read it. Collaboration rooms show the room code text at every width. Checked in Playwright at 320, 349, 350, 639 and 640 px. Covers minor-findings t13-timer round 1 entry 1 and its round 2 repeat.
- **AC-H3c.** Amends AC-F36 for the menu header. Each avatar is an image (`role="img"`), a 24 px circle with the first character of the display name in upper case, in that person's presence color (the color of the person's editor cursor). It's filled while the person is online and hollow while offline. Its accessible name and its tooltip read "<name>, <role>, <state>". The role is the role badge text and shows only in interview rooms. The state is "online" or "offline". Examples: "Bob, online", "Cara, Candidate, offline", "Alice, Interviewer (you), online". In the menu header, the word "offline" moves into this name, the tooltip and the menu's people list. The 24 px size is checked in Playwright.
- **AC-H3d.** The open room menu lists each person on 1 line, above the menu items: the name, the role badge text in interview rooms, and "offline" while the person is offline. These lines aren't menu items, and the arrow keys, Home and End skip them. Every menu item keeps its full height. When the menu is taller than its maximum height, it scrolls. Checked in Playwright at 375 px in an interview room as the interviewer with a problem picked: each menu item's height is at least its `scrollHeight`.
- **AC-H3e.** In the full header, a name that doesn't fit ends with an ellipsis and keeps the full name in a tooltip (`title`). The presence dot, "offline" and the role badge stay whole while the names shrink. Checked in Playwright with 30-character names at 840 px in a Collaboration room and at 1280 px in an interview room, where the names must be cut: a cut name's element has `text-overflow: ellipsis` and `scrollWidth` greater than `clientWidth`, and the role badges are whole.
- **AC-H3f.** No header control is covered or out of reach at any width. Checked in Playwright at 320, 375, 639, 640, 768, 820, 839, 840, 1024, 1279 and 1280 px, with 30-character display names, in a Collaboration room as each person, and in an interview room as the candidate and as the interviewer. The interview room has a problem picked, a target set and the AI interviewer off, so End interview shows. Each room is checked on the Solver and on the Problems page after the pick ("Back to Solver"). The menu header is also checked while disconnected at 320, 375, 639 and 640 px. The test closes the socket with `page.routeWebSocket` and keeps refusing the reconnect while the checks run. The theme toggle isn't part of these checks: area G's task adds it to the header and runs them again. At each width:
  - No 2 header items' boxes intersect. Items: CodeShare, the mode label, Share, the room code text, the timer, the target text, the Target button, End interview, each person's entry or avatar, the view toggle, "?", Leave room, "Reconnecting..." and Room menu, where each shows.
  - Every item is inside the header's box.
  - `document.elementFromPoint` at the center of each control returns that control or an element inside it.
  - The room code text is 1 line high where it shows.
  - The page doesn't scroll sideways.
- **AC-L48.** In interview rooms, before the timer starts, a set target shows as "Target 10 min" with no slash. After the start it shows as "12:34 / 10 min". The interviewer's Target button reads "Add target" with no target and "Change target" with one. Its accessible names stay "Add interview target" and "Change interview target".
- **AC-L23.** In the open room menu, End moves focus to the last menu item and Home moves it to the first.

### Controls and dialogs

- **AC-L22a.** Amends AC-F35: every icon-only button is also at least 24 px wide, so it's at least 24 by 24 px. Checked in Playwright on the "Room menu" button at 375 px, the Share dialog's Close button and its 2 copy buttons at 375 and 1280 px, and the 2 panel toggles in the Solver toolbar and the "?" Help button at 1280 px.
- **AC-L22b.** In the target form, Set and Cancel are at least 24 by 24 px and have at least 12 px between their text and each side edge. Checked in Playwright.
- **AC-XB4.** "Dismiss notice" and "Close scorecard" are at least 24 by 24 px. Checked in Playwright: "Dismiss notice" on the room error notice, which a custom test case past the room limit (3 in the browser tests) raises, and "Close scorecard" on a scorecard that the browser tests' AI stub returns.
- **AC-L21.** Cancel in the confirm dialogs has space between its text and each side edge: its box is at least 24 px wider than its text. Checked in Playwright on the "Leave this room?" dialog.
- **AC-XB5.** Cancel in the Import dialog has the same side space as in AC-L21. Checked in Playwright (import is on in the browser tests).
- **AC-L24.** At 375 px, the Share dialog keeps at least 16 px between each side and the screen edge, like the other dialogs. Checked in Playwright.
- **AC-L25.** The target form is fully inside the viewport when it opens from the room menu or from the Target button. Checked in Playwright at 320, 375, 768, 1024 and 1280 px.
- **AC-L58.** In the scorecard, the 1-line summary takes the full width of the content area, and "Show full summary" sits on its own line below it. AC-F44 still holds. Checked in Playwright at 375 px on a scorecard with a long summary from the browser tests' AI stub: the summary's box is as wide as the content area, and the top of "Show full summary" is at or below the bottom of the summary's box.
- **AC-NB1.** The Playwright test in `e2e/tests/75-keyboard-and-phone.spec.ts` that is named "every room dialog traps focus, closes on Escape and returns focus" at 134e5f3 gets a name that lists the dialogs it opens (Import, Share, Help and Leave), and doesn't claim every dialog. The Scorecard dialog's keyboard behavior stays covered by `sharedDialog.test.tsx`. (minor-findings t28-browser-tests)

### Problems page

- **AC-L8a.** Amends AC-F23 below 640 px: rows have no category column, and a title can take 2 lines, so a row can be taller than 52 px. At 640 px and wider, rows stay single-line and 44 to 52 px tall, with the category column. Checked in Playwright: at 375 px no title is cut (`scrollHeight` at most `clientHeight` on every title), and at 640 px the category column shows.
- **AC-L8b.** Each problem title has a tooltip (`title`) with the full title, at every width. Checked in a component test, since it's an attribute.
- **AC-L13.** The keyboard focus outline on a problem row is drawn inside the row, so the scroll container can't cut its sides. Checked in Playwright: a row with keyboard focus has a computed `outline-offset` of at most minus the outline width.
- **AC-L14.** Amends AC-F26: at phone width, the open Filters panel sits in the sticky bar under the search box while it's open. Opening Filters doesn't move the list. Checked in Playwright at 375 px: after a scroll of 1200 px, pressing Filters changes the list's scroll position by no more than the open panel's height (it doesn't jump toward the top), and focus is on the Category control, which is in view.

### Solver

- **AC-L28.** With a problem loaded, the Solver page has exactly 1 h1, the problem title, and no heading level is skipped: each heading is at most 1 level below the heading before it. This also holds for a problem with no constraints and no visible test cases, with each Results tab open.
- **AC-L41.** Below 768 px, the keyboard focus outline on a Solver tab is drawn inside the tab. Checked in Playwright like AC-L13.
- **AC-L47.** Amends AC-F39: at 768 px and wider in interview rooms, the AI chat column is at least 240 px wide, and the results area next to it takes the rest. While the AI is off, all of its text and "Start AI interview" can be scrolled into view, and the button is at least as tall as its label. Checked in Playwright at 768 px: the column is at least 240 px wide, the button's height is at least its `scrollHeight`, and the empty state scrolls when its content is taller than the panel.
- **AC-XB3.** No button in the Solver's panels, test cases, results or AI interviewer panel is shorter than its content. Checked in Playwright at 375, 768 and 1280 px in both room types: every visible button there has a height of at least its `scrollHeight`.

### Status, Privacy and Terms

- **AC-L16a.** On the Status page, a version that is a 40-character hex commit hash shows as its first 7 characters, with the full hash in a tooltip (`title`). Any other version shows as it is.
- **AC-L16b.** At 375 px the status row keeps the uptime and version inside its box, and at 320 px /status doesn't scroll sideways. Checked in Playwright with a 40-character version.
- **AC-XB7.** The 320 px reflow test in `e2e/tests/70-a11y.spec.ts` checks /status as well as /privacy and /terms.
- **AC-L17a.** A chart's value labels ("0" and the top value) don't touch a gridline or the baseline. Checked in Playwright with a status response that has history.
- **AC-L17b.** When the first and last points of a chart fall on different days in local time, the time labels under the chart show the date and the time, for example "Dec 12, 21:05" and "Dec 13, 21:04". When they fall on the same day, the labels show the time only, as now.
- **AC-XB6.** A chart point's x position comes from its time between the first and last point, so a gap with no rows takes the width of its time span. The hover line and tooltip go to the point nearest the pointer in time. Checked in a unit test on the SVG coordinates, which come from the data and not from CSS.
- **AC-L20.** Amends AC-F35: links inside a sentence and `summary` elements count as controls. On /status, /privacy and /terms at 375 and 1280 px, every visible link, button and summary is at least 24 px tall, including the footer links, the links in the legal text, "View as table" and "Server details". Checked in Playwright.

### CSS foundations

- **AC-XB1.** A Tailwind utility on an element that also has a `.ui-*` class sets its property. Checked in Playwright with computed styles: Submit has 12 px left and right padding and 6 px top padding, and Run has 6 px top padding, as their padding utilities say. The hint Deny button, the 1 `.ui-*` button with a color utility, still changes color on hover: its computed color while hovered differs from its color at rest.
- **AC-XB2.** Monospace text uses the app's monospace font. The computed `font-family` starts with "JetBrains Mono" for the room code in the header and in the Share dialog, the timer, the Home room code field and a test case value. Checked in Playwright. Elements with `font-mono` (scorecard score numbers, the AI message line link, the Status tiles, circuit names and table) use the same font stack.

### Solver and Problems page

### Solver panels

- **AC-M6a.** At 1280 by 800, the problem panel toggle's label and icon always match the panel: "Hide problem panel" while it's open and "Show problem panel" while it's collapsed, whatever collapsed or opened it (the toggle, Home or Enter on "Resize problem panel", a double click on it, or a drag below the minimum). The results panel toggle does the same with "Hide results panel" and "Show results panel". Checked in Playwright with the real panel library: focus "Resize problem panel", press Home, and the toggle reads "Show problem panel".
- **AC-M6b.** Opening a collapsed panel gives it the size it had before it collapsed, or its default size when that isn't known, and never less than its minimum: the problem panel 40% of the Solver width (minimum 20%), the results panel 35% of the right column height (minimum 15%). This holds for the 2 toolbar toggles and for every path that brings Results forward (Run, Submit, a runner error, a run in the interview chat column layout). Checked in Playwright at 1280 by 800: Home on "Resize problem panel", then the toggle, gives a problem panel at least 20% of the Solver width, labelled "Hide problem panel"; a second press collapses it and the label reads "Show problem panel".
- **AC-M10.** Each resize handle ("Resize problem panel", "Resize results panel") is at least 4 px across: wide for the column handle, tall for the row handle. When it has keyboard focus it shows the 2 px focus outline of AC-F33, drawn above the panels next to it. Checked in Playwright at 1280 by 800 (the focused handle's box and its computed outline).
- **AC-L35.** The right column (toolbar, editor and results) can't be narrower than 30% of the Solver width. At 1280 by 800, End on "Resize problem panel" leaves the right column at least 30% of the Solver width, and Run and Submit stay visible and clickable. Checked in Playwright.
- **AC-XE1.** The editor can't be shorter than 25% of the right column height, and the open results panel can't be shorter than 15%; below that it collapses. At 1280 by 800, Home on "Resize results panel" leaves the editor at least 25% of the column height, and after End the results panel is either collapsed or at least 15% tall. Checked in Playwright.
- **AC-XE2.** After a reload, both panels are open and the toggles read "Hide problem panel" and "Hide results panel", also when a panel was collapsed before the reload. A layout saved by an earlier release still loads, and its saved results tab is kept. Checked in Playwright (collapse, reload, read both labels) and in a unit test for the stored format.
- **AC-XE3.** Each resize handle shows a 1 px divider line. The line gets stronger (more contrast with the panel background) while the pointer is over the handle, while the handle has keyboard focus, and while it's dragged. Its colors are `color-mix` of the `--color-accent` token in `index.css`, not a color that only works on a dark background, and in dark they draw today's colors. Area G's g02 sets the resting line to the section line color, and in light mode the light accent makes the strong state darker (AC-G3). Checked in Playwright (computed style of the line at rest, with the pointer at the center of the handle, with keyboard focus, and while dragged).
- **AC-XE9.** The focus outline guard test also scans `apps/client/src/index.css` and fails on any rule that sets `outline: none` or `outline: 0` for a `:focus` or `:focus-visible` state. (The other half of this defect, the class-only AC-F3 test, is covered by AC-L33.)
- **AC-NE1.** The Solver's phone query is the exact opposite of its chat column query, so at every viewport width, fractional widths such as 767.5 and 767.99 px included, exactly 1 of the 2 matches. Unit test with the `matchMedia` mock at 767, 767.5, 767.99 and 768 px. (minor-findings t25-solver-phone, both rounds.)
- **AC-L45.** Below 768 px, `--notice-bottom-offset` is set before the browser first paints the Solver's bottom action bar, so a notice that already shows (such as the pick notice) never covers Run or Submit when the Solver opens. Component test that reads the offset before paint (for example in a layout effect that runs after the Solver's).

### Editor

- **AC-L31.** Your own selection in the editor is a translucent highlight in the editor theme's text color (white in the current dark theme), not red. Every color in the editor theme is a 6 or 8 digit hex value (unit test on the exported theme colors). The selection and border colors are the theme's text color (`editor.foreground`) plus an alpha, so they don't stay white on a light background: `1F` for the selection and the input border, `0F` for the widget border. Area G adds the light editor theme with the same rule. Checked in Playwright: the background of a selected range isn't red.
- **AC-XE4.** The editor's find and suggest widget borders and the find input border are translucent, in the editor theme's text color, not red (covered by the same hex test as AC-L31).
- **AC-L32.** In the editor, Ctrl+Shift+M on a Mac and Ctrl+M elsewhere switch what Tab does, and the hint follows the current mode. While Tab indents, it reads "Press <key> to make Tab move focus out of the editor" (the AC-F4 text). While Tab moves focus, it reads "Tab moves focus. Press <key> to make Tab indent." In both, <key> is the user's platform key. Pressing the key again goes back. Amends AC-F4. Checked in Playwright with the real editor: after the key, Tab moves focus out of the editor and the hint shows the second text.
- **AC-L36.** Below 768 px the Tab key hint shows at the top right of the editor. At 768 px and wider it stays at the bottom right. Checked in Playwright at 375 by 800: with the hint and a notice both showing, their boxes don't overlap.

### Test case form

- **AC-M7a.** Cmd+Enter or Cmd+Shift+Enter (Ctrl on other platforms) in a field of the Add Test Case form does nothing: no `CODE_RUN`, `CODE_SUBMIT` or `TESTCASE_ADD` is sent, the typed values stay, and the Test Cases tab stays selected. Plain Enter still adds the case. Amends AC-F38: the shortcuts work from the editor and the page, except inside this form. Checked in a component test and in Playwright, because only a real browser shows whether a modified Enter submits the form.
- **AC-M7b.** Values typed in the Add Test Case form stay after switching to another Results tab and back, and after the window crosses 768 px in either direction.
- **AC-XE5a.** A run started by the partner brings Results forward and keeps the values typed in the form.
- **AC-XE5b.** The typed values stay when the room sends the current problem again (a `PROBLEM_LOADED` for the same problem, as on a reconnect or rejoin). They clear when a different problem is loaded.
- **AC-L42.** When the form rejects a value, the field that failed gets `aria-invalid="true"` and `aria-describedby` naming the error, which keeps `role="alert"`, and focus moves to that field. Both attributes clear when the field is edited or the case is added. The error texts don't change.
- **AC-L44d.** After Cmd/Ctrl+Enter in a field of the Add Test Case form, focus stays in that field.

### Solver keyboard and focus

- **AC-L40a.** Home and End move focus and selection to the first and last tab, in the Results tabs (every width) and in the phone panel tabs (Problem, Code, Results). Amends AC-F34.
- **AC-L40b.** Each Results tab has an id and `aria-controls` naming an element in the page with `role="tabpanel"` and `aria-labelledby` naming that tab. The panel of an unselected tab is hidden. Amends AC-F34.
- **AC-L44a.** After Enter on a problem row opens the Solver, focus isn't on the page body, and the next Tab reaches "Skip to content". This is area A's page change rule (AC-L4) applied to this path. The Tab order is checked in Playwright, as for AC-L4, because jsdom doesn't keep the browser's focus starting point.
- **AC-L44b.** After Retry is pressed while it has focus, focus moves to the Results tab panel while the run shows, and to the new Retry button if the runner error comes back. Focus is never left on the page body.
- **AC-L44c.** After "Dismiss notice" is pressed, focus goes back to the element that had it before the dismiss button, when that element is still in the page, and otherwise to the page's `main` element. Focus is never left on the page body.

### Problems page

- **AC-L9.** The Difficulty filter's default option and its button text read "All difficulties". The control's accessible name stays "Difficulty". Checked in Playwright at 1280 by 800 and 800 by 800: the text isn't cut or truncated.
- **AC-L10.** Search matches a problem when its title or its category contains the query (case ignored), or when the trimmed query is a whole number equal to the problem's number. "7" finds number 7 and not 17 or 70. "graph" finds every problem in Graphs and Advanced Graphs. The count reads "N of <total>" (AC-F53).
- **AC-L12.** The search text and both filters are kept per room code for the browser tab's session. They come back after going to the Solver and back and after a reload, and the list is filtered by them on the first render. Stored values that aren't valid (wrong type, unknown difficulty) are ignored, and the filters start empty.
- **AC-L15.** In an interview room, when a problem is already picked, the candidate's Problems page shows "The interviewer picked <title>." and a "Go to Solver" button that opens the Solver. While no problem is picked, it shows the AC-F3 line "The interviewer picks the problem. You'll move to it automatically." A join still moves nobody (AC-F2). Amends AC-F3.
- **AC-L33.** The candidate's disabled problem rows have a computed opacity of 0.4 after their entry animation, and a row that becomes disabled later reaches 0.4 within 200 ms. Rows still fade in on load. Checked in Playwright (computed opacity of a candidate's row), and by a CSS text test that the `fade-up` animation leaves no opacity behind. This check is added to the class-only AC-F3 test.
- **AC-XE8.** Rows disabled during a run or before the join completes are dimmed to 0.4 the same way, for both people. Covered by the AC-L33 Playwright check, because the same style dims every disabled row.

### Problem order

- **AC-L11a.** Inside each category, the Problems list follows the public NeetCode 150 roadmap order, and each problem's fixed number follows it. Arrays & Hashing starts with Contains Duplicate (1), Valid Anagram (2) and Two Sum (3). If the cited public list orders these 3 differently, the list wins, and this example and the Playwright check follow it. Imported problems still come last under "Imported" with no number, in their current order (category, then title). Amends AC-F24 (order inside a category) and AC-F51 (the numbers change once, with this release). Checked in Playwright on the seeded test database (Two Sum shows number 3).
- **AC-L11b.** On a new database (migrations, then the seed), every seeded problem gets its roadmap position from the seed, and the list order matches AC-L11a.
- **AC-L11c.** On a database seeded before this release, the migrations alone (no seed run) give every seeded problem, soft-deleted ones included, the same roadmap position as the seed. A unit test checks that the migration's positions equal the seed's order.

### Problem text

- **AC-L46a.** Every subscript in the seed problem text (descriptions and constraints) uses an underscore: `[a_i, b_i]`, `0 <= a_i, b_i < numCourses`, `start_i`, `x_j`, `x_1`. A name in the problem's parameter names (for example `s1`, `s2` and `s3` in Permutation in String and Interleaving String) is a name, not a subscript, and stays as it is. In Interleaving String, the substring notation becomes `s = s_1 + s_2 + ... + s_n`, `t = t_1 + t_2 + ... + t_m`, `s_1 + t_1 + s_2 + t_2 + s_3 + t_3 + ...` and `t_1 + s_1 + t_2 + s_2 + t_3 + s_3 + ...`. In Word Ladder, where `s1` isn't a parameter name, the sequence becomes `beginWord -> s_1 -> s_2 -> ... -> s_k`, with `s_i` and `s_k`. No description or constraint contains a word from the fixed list of bare forms in the fixtures test (`ai`, `bi`, `starti`, `endi`, `xi`, `yi`, `fromi`, `toi` and the like); the test skips each problem's parameter names. Powers keep the `10^5` form.
- **AC-XE7.** On a database seeded before this release, the migrations alone update the description and constraints of every problem that AC-L46a changes, to exactly the seed's values. A unit test compares the migration's values with the fixtures.
- **AC-L46c.** An imported problem gets subscripts in the same notation: `a<sub>i</sub>` in the description or the constraints becomes `a_i`.
- **AC-XE6.** An imported problem keeps powers in its constraints: `10<sup>4</sup>` becomes `10^4`, as the description already does.
- **AC-L46b.** The problem panel shows each visible test case as an example, under the description and above the constraints, in the Test Cases tab's order. Each has a heading "Example 1", "Example 2" and so on, then a line "Input: " with each parameter as `name = value` joined by ", " (for example "Input: nums = [2,7,11,15], target = 9") and a line "Output: " with the expected value (for example "Output: [0,1]"). Inputs follow the starter code's parameter order, and values are JSON as in the Test Cases tab. With no visible test cases, no example shows.

### Interview room

Handoff findings M16, M17, M18, M19, M20, L49, L50, L51, L53, L54, L55, L56, the extra defects of investigation F, and the open entries of the minor-findings sections t07-server-timer, t08-server-info, t15-scorecard, t16-interview-chat, c1-cleanup and c3-cleanup.

"Notice" is the overlay notice from AC-F56. "Alex" stands for the display name in the event.

### Ending the interview

- **AC-M16a.** The header's End interview (the header's End button, and the item in the header menu) asks "End the interview?" with the text "The timer stops for both of you." and the button "End interview". The AI panel's End keeps "End the interview and create the scorecard?". Amends AC-F42: its title applies only to the AI panel's End, the only End that creates a scorecard.
- **AC-M16b.** After the interview ends, both people see the word "Ended" next to the stopped timer. A reload or a late join shows it too, from room state. It doesn't show before the first pick or while the timer runs.
- **AC-M16c.** When End interview stops the timer in an interview room, with or without the AI interviewer, the server sends `interview:ended` once to everyone in the room, with `endedBy` (the interviewer's display name) and the version of the end commit. A refused End, an End after the end, and an End in a Collaboration room send none.
- **AC-M16d.** On `interview:ended`, each person, including the one who pressed End, sees the notice "Alex ended the interview" once. A room state that carries the end (a join, a reload, a reconnect) shows no notice. A payload with an invalid name shows no notice.
- **AC-M16e.** After the interview ends, both headers show the "Ended" label at every width. Below 640 px the target text is visually hidden after the end, and screen readers still read it. Checked in Playwright with the AC-H3f checks (no 2 header items overlap, every item is inside the header, `document.elementFromPoint` at the center of each control returns it, and the page doesn't scroll sideways) at the AC-H3f widths, with "Ended" counted as a header item, in an interview room after End interview, as the candidate and as the interviewer, on the Solver and on the Problems page.
- **AC-M17a.** In an interview room after the end, `interviewer:toggle` with `enabled: true` gets `interviewer:error` "The interview has ended.". The AI interviewer stays off and nothing greets. Turning the AI interviewer off still works.
- **AC-M17b.** In an interview room after the end, once the AI session has closed (its scorecard was sent, or none was open), picking another problem doesn't start a new AI interviewer session, and a chat message or End sent to the AI interviewer gets `interviewer:error` "The interview has ended.". Room state sent then says the AI session ended. While a scorecard compiles after the end, End still gets `scorecard:pending`, and after a failed scorecard End still retries it. After a failed scorecard, a pick doesn't move the AI interviewer to the new problem: it doesn't greet, and a retried End scores the problem it was on. A room with the AI off never reads as "session ended". In Collaboration rooms, and in interview rooms while the timer runs, a switch after a finished AI session still starts a new session, and the text stays "This interview has ended. Pick another problem to start a new one."
- **AC-M17c.** After the interview ends, the AI tab shows no "Start AI interview" button, for any role.
- **AC-XF1a.** After the AI scores a solved problem while the timer runs, the header offers End interview with the "End the interview?" confirm, and an End sent from it stops the timer and creates no scorecard.
- **AC-XF1b.** When the interviewer then switches problem, the header doesn't offer End interview while the AI's next session is starting: the room state says the AI session isn't ended and no scorecard is pending, but the AI tab still shows "Interview complete". This also holds after a reload in that window (AC-XD8). Once the new session starts, the AI panel's End is offered, as before.
- **AC-XF2.** With the AI interviewer off after the end, the AI tab reads "The interview has ended." for both roles, and says nothing about scoring. Amends AC-F61: after the end, both roles see this same text.
- **AC-XF5.** An End sent while the AI interviewer is on and no problem has been picked gets `interviewer:error`: "The interview starts when the first problem is picked." in an interview room, and "The AI interviewer starts when a problem is picked." in a Collaboration room. It isn't counted toward the End rate limit.
- **AC-NF1.** (c3-cleanup entry 1, and the rest of t07-server-timer entry 3.) In an interview room with no open AI session, an End that fails because the rate limit store or the room write fails gets `interviewer:error` "The timer isn't available right now. Try again.", not the AI interviewer's text.

### Scorecard

- **AC-M18a.** In an interview room, the scorecard's duration is the room timer's time: the stopped time when it follows End interview, and the time so far when it follows a solved problem. After a problem switch it still covers the whole interview. In a Collaboration room it stays the AI session's time.
- **AC-M18b.** The scorecard carries `problemCount`: the number of different problems in the AI interviewer's transcript, counting the scored problem and leaving out the placeholder `legacy` from AC-NF2. The field is optional, so a scorecard stored by the earlier release still loads and is sent.
- **AC-M18c.** The line under the scorecard dialog's title reads "Scored on Two Sum · 4 min 12 s". When the scorecard covers 2 or more problems it reads "Scored on Two Sum (last of 2 problems) · 4 min 12 s", and Correctness is labelled "Correctness (last problem)". "Copy as Markdown" then adds the line "Scored on Two Sum (last of 2 problems)" under its title and uses the same Correctness label. A scorecard without `problemCount` reads as 1 problem.
- **AC-L56.** After "Copy as Markdown" copies, a polite live region inside the dialog holds "Copied". A second copy is announced again. A failed copy announces nothing, and the button keeps "Copy as Markdown". The button goes back to "Copy as Markdown" 2 seconds after the last copy, and nothing changes state after the dialog closes.
- **AC-XF6.** The client checks `scorecard:ready` with the shared scorecard schema. A payload that fails isn't shown and is logged, "Compiling..." ends, and the AI tab shows the error "The scorecard couldn't be shown."
- **AC-NF3.** (t15-scorecard round 2 entry 3.) "Show full summary" shows only when the 1-line summary is cut off, and "Show less" shows while it's expanded. A summary that fits on 1 line has no button. When the layout can't be measured, the button shows. Checked in a browser test (Playwright) with a short and a long summary.

### AI interviewer panel

- **AC-M20a.** While the AI interviewer is on, the AI panel header has a "Turn off AI interviewer" button for whoever can turn it on: the interviewer in an interview room, and either person in a Collaboration room. The candidate in an interview room doesn't see it. It's disabled while "Compiling..." shows and while disconnected.
- **AC-M20b.** "Turn off AI interviewer" opens a confirm titled "Turn off the AI interviewer?" with the text "The chat and the scorecard are cleared for both of you." and the button "Turn off". Cancel sends nothing. Turn off sends `interviewer:toggle` with `enabled: false` once. The confirm stays open when the window crosses 768 px, and closes by itself when the AI goes off, a scorecard starts compiling, or the connection drops. After the server's answer both people see the off state with an empty chat and no "View scorecard", also when a scorecard arrived on the page, and a scorecard dialog that is open closes. Turning the AI on again doesn't bring the old scorecard back. Amends AC-F10: Turn off removes the scorecard from the page.
- **AC-M20c.** "Start AI interview" opens a confirm titled "Start the AI interviewer?" with the button "Start". Its text is "It watches the candidate's code, asks questions, and scores the interview when it ends." in an interview room, and "It watches your code, asks questions, and scores the session when you end it." in a Collaboration room. Nothing is sent until Start is pressed, then `interviewer:toggle` with `enabled: true` is sent once. The confirm stays open when the window crosses 768 px, and closes by itself when the AI comes on, the interview ends, or the connection drops.
- **AC-M20d.** Focus doesn't fall to the page body after these confirms. When the AI comes on after a confirmed Start, focus moves to the AI panel's phase label. When it goes off after a confirmed Turn off, focus moves to "Start AI interview", or to the AI tab's text when Start isn't offered.
- **AC-M20e.** At 768 px and 375 px wide, the AI panel header's phase label and buttons stay inside the panel and don't overlap. They wrap to a second row when they don't fit. Checked in a browser test (Playwright).
- **AC-L54.** While the scorecard compiles, the interviewer sees "Compiling the candidate's scorecard..." and the candidate keeps "Compiling your scorecard...", both with the spinner. Amends AC-F62.
- **AC-XF3.** After the AI panel's End is confirmed and the AI session wraps up, focus moves to the panel's phase label ("Interview complete"), not the page body.
- **AC-XF4.** An error in the AI panel, in the off state and the on state, has `role="alert"`.
- **AC-NF4.** (c1-cleanup.) The AI panel's End confirm closes by itself when the AI interviewer turns off while it's open.

### Timer and target

- **AC-L49.** The target field accepts digits only. "7.5", "1e1", "+10", "4", "181" and an empty field show "Enter a whole number from 5 to 180." and send nothing. "10" sends 10.
- **AC-L50a.** When the server accepts a new target, it sends `interview:target:changed` once to the other people in the room, with `minutes`, `setBy` (the interviewer's display name) and the version of the commit. The person who set it gets none. A refused target sends none.
- **AC-L50b.** On `interview:target:changed`, the candidate sees the notice "Alex set the target to 8 min". A room state with a new target shows no notice. An event older than the room state already applied shows no notice, and so does an event with an invalid name.
- **AC-L51a.** When the running timer reaches the target while the page is open, each person sees the notice "Target time reached (5 min)" once. Only a tick of the running timer counts. A page that loads past the target, a room state that moves the time past it (such as after a reconnect), and a new target below the time so far show no notice. A later, higher target can notify again. A stopped timer never notifies.
- **AC-L51b.** While the time is at or past the target, the timer's screen reader label adds ", past the 5 min target".

### Focus, announcements and unread counts

- **AC-L53a.** After End interview is confirmed from the header's End button and the end arrives, focus is on the "Ended" label, not the page body. The header menu keeps returning focus to the menu button.
- **AC-L53b.** When a scorecard dialog that opened by itself closes, focus goes to the AI panel's "View scorecard" button when it's on screen, and otherwise to the page's main area. A scorecard opened from "View scorecard" still returns focus to that button. Amends AC-F29 to AC-F32: when the control that opened a dialog is gone, or nothing had focus, the dialog puts focus on a fallback inside the page, never the body.
- **AC-M19a.** Each chat message that arrives live (`interviewer:message`) is announced in a polite live region as "<author>: <text>", on every room page and at every width, also when the AI tab isn't shown. AI messages reach everyone. A person's message reaches the other person and never its author, so in an interview room the interviewer hears the candidate's messages. In a Collaboration room where both people have the same display name, neither hears the other's messages.
- **AC-M19b.** Messages that arrive in a transcript (`interviewer:history` on a join, a reload or a reconnect, and `interviewer:state` on a switch or a runner takeover) aren't announced, and each live message is announced once.
- **AC-L55a.** While the unread badge shows, the phone bar's AI interviewer button and the "AI interviewer" results tab are named "AI interviewer, 1 unread message", or "AI interviewer, 3 unread messages". The badge's number isn't read on its own.
- **AC-L55b.** Below 768 px, on the Problem or Code tab, a new AI message shows the badge with its count on the phone bar's AI interviewer button.

### Other open review findings

- **AC-NF2.** (t08-server-info entry 2.) Decoding a stored AI interviewer state never drops a message. A message with no problem id gets the armed problem, or the placeholder problem id `legacy` when no problem is armed.
- **AC-NF5.** (c3-cleanup entry 2.) In a problem description or hint, the `code` element of a code span holds exactly the text between its backticks, spaces included.

### Section lines and light mode

The owner added 2 requests on 2026-12-13, after the other parts were written (decisions.md, "Added by the owner on 2026-12-13"). These tasks run after every other task, so the criteria and the design assume a codebase where the other areas are merged.

"Section line" means the line between 2 sections of a page. "Inner line" means a line inside a section. "Light block" means the `:root[data-theme="light"]` rule in `index.css` that holds the light token values. "Stored choice" means the value under the local storage key `codeshare:theme`. "Theme toggle" means the button from AC-G18. "Browser test" means a Playwright test in `e2e/tests`.

### Section lines

- **AC-G1.** A new color token `--color-border-section` is `rgba(255, 255, 255, 0.18)` in dark and `rgba(9, 9, 11, 0.18)` in light. A unit test reads both blocks of `index.css`. Over `--color-bg-primary`, the section line has a contrast ratio of at least 1.3:1 in each theme. Its ratio is also higher than those of `--color-border-subtle` and `--color-border-strong` in the same theme.
- **AC-G2.** In a room, these section lines are 1 px, solid, and have the section line color in both themes. Each line is checked in a browser test through the computed `border-*-width`, `border-*-style` and `border-*-color` of the element that draws it:
  - The room header's bottom edge, in the full header and in the menu header, on the Solver and on the Problems page.
  - The bottom edge of the waiting banner. The reconnecting banner and the room closed banner use the same line. A component test checks the class of those 2, and the browser test checks the waiting banner.
  - On the Problems page, the line under the search and filter controls: the sticky filter bar's bottom edge at every width, so it stays under the controls after a scroll. Below 640 px, the block under the sticky bar (`problems-phone-filters` at 134e5f3, which holds the Import button after b05) keeps its inner line.
  - At 768 px and wider in an interview room, the left edge of the AI chat column.
  - Below 768 px, the bottom edge of the Solver's tab bar (Problem, Code, Results) and the top edge of the bottom action bar (Run and Submit).
  - The check runs at 1280 by 800 and at 375 by 800, in a Collaboration room and in an interview room.
- **AC-G3.** Each Solver resize handle ("Resize problem panel", "Resize results panel") shows its 1 px line at rest in the section line color, at opacity 1, in both themes. On hover, with keyboard focus and while dragged, the line is the accent color at 96% alpha: white in dark and `#09090b` in light. Its glow comes from the accent color too. Amends AC-XE3 for the light theme: there, "stronger" means closer to the accent, so the line gets darker. This is checked in a browser test at 1280 by 800, through the computed `background-color`, `opacity` and width or height of each handle's `::before` line, at rest and with keyboard focus, in both themes.
- **AC-G4.** On the other pages, these section lines are 1 px, solid, and have the section line color in both themes. Each is checked in a browser test as in AC-G2:
  - Home: the bottom edge of the top bar with "CodeShare".
  - The invite code page: the bottom edge of its top bar. The browser test shows the page by routing `/api/access/session` to a response with `authenticated: false`.
  - The Join page: the line between its text column and its form. That is the form column's top edge below 1024 px and its left edge at 1024 px and wider. Also the rule above the message on the "Couldn't reach CodeShare", room not found and room full screens.
  - Status, Privacy and Terms: the top edge of the footer.
- **AC-G5.** Inner lines stay fainter than section lines. They keep `--color-border-subtle`, or `--color-border-strong` where they use it at 134e5f3. This is checked in a browser test in both themes, on the bottom edge of the Solver toolbar, the bottom edge of the Results tab bar and the line between 2 problem rows. Each computed color is `rgba(255, 255, 255, 0.06)` in dark and `rgba(9, 9, 11, 0.06)` in light.

### Light mode: theme and colors

- **AC-G6.** Without a stored choice, the site opens in the device's theme. That is light when the browser reports `prefers-color-scheme: light`. Otherwise it's dark, also when the browser reports no preference or can't report one. With a stored choice of `light` or `dark`, the site opens in that theme, whatever the device setting is. The root element carries `data-theme="light"` or `data-theme="dark"` before the app's main module runs, so the first frame is drawn in the right theme. This is checked in a browser test for 4 cases: a light device with no choice, a dark device with no choice, a light device with a stored `dark` choice, and a dark device with a stored `light` choice. `colorScheme` is emulated, the stored choice is seeded with `addInitScript`, and the request for the main module is held. While it's held, the attribute and the `theme-color` meta (AC-G12) are already right. After the load, the body's computed background is `rgb(255, 255, 255)` in light and `rgb(9, 9, 11)` in dark.
- **AC-G7.** Without a stored choice, a change in the device setting switches the theme at once, with no reload, on every page. With a stored choice, a change in the device setting changes nothing. This is checked in a browser test with `page.emulateMedia({ colorScheme })` after the load, on Home, Problems and the Solver.
- **AC-G8.** The choice is kept in the browser's local storage under `codeshare:theme`, as `light` or `dark`. No key means "follow the device". Any other value is ignored, and the site follows the device. When local storage can't be read or written, the site follows the device. A theme change still applies until the page reloads, because the theme module keeps it in memory. No error shows and nothing is logged. After a reload the site follows the device again. This is checked with unit tests of the theme module, and with 1 browser test on Home where `localStorage` throws on every access: the page opens in the device's theme and shows no error.
- **AC-G9.** The Content Security Policy doesn't change: `script-src 'self'`, with no `'unsafe-inline'`, hash or nonce. `apps/client/index.html` has no inline script: every `<script>` element has a same-origin `src`. A unit test with the AC-XC11 guard fails when `index.html` gains a `<script>` element without `src`, or when `buildContentSecurityPolicy` returns a `script-src` other than `'self'`.
- **AC-G10.** Every `--color-*` token reads the value given in the Design table for the active theme, through the root element's computed style, in both themes. The test parses each value and compares the RGBA channels within 1/255, because a production build's minifier rewrites hex and `rgba()` text. This includes the tokens that only plain CSS rules use (`--color-overlay`, `--color-shadow`, `--color-focus-ring`, the presence colors) and `--color-accent-hover`. This is checked in a browser test. The dark values in the `@theme` block don't change. The only additions are the 3 new tokens the Design table lists. A unit test compares them with the values at 134e5f3.
- **AC-G11.** Contrast holds in both themes. The unit test in `themeContrast.test.ts` runs its checks once for the `@theme` block and once for the light block. Both blocks must declare the same `--color-*` names. The `@theme` block also holds font, radius and transition tokens, which the light block doesn't repeat. In each theme:
  - Each text token is at least 4.5:1 on `--color-bg-primary`, `--color-bg-secondary` and `--color-bg-tertiary`. The text tokens are text-primary, text-secondary, text-tertiary, accent-text, success-text, warning-text, error-text, info-text, difficulty-easy, difficulty-medium and difficulty-hard.
  - Each status text is at least 4.5:1 on its own subtle color, laid over bg-primary.
  - Text in bg-primary on the accent (filled buttons) is at least 4.5:1.
  - success, warning, error, info, accent and focus-ring are at least 3:1 on the 3 backgrounds.
  - Each of the 8 presence colors is at least 4.5:1 on bg-primary and bg-secondary, because cursor labels and avatar initials put text on them or in them.
  - The difficulty colors keep the AC-F69 rules: chroma of at least 24, and hues at least 30 degrees apart.

  The 4 existing checks keep their assertions and still read the dark values.
- **AC-G12.** The root element's computed `color-scheme` is `light` in the light theme and `dark` in the dark theme, so native controls and scrollbars match. The `<meta name="theme-color">` content is `#ffffff` in light and `#09090b` in dark. It follows every theme change. This is checked in a browser test at load and after a change in the device setting, and in a unit test of the theme module for a stored change.
- **AC-G13.** No color is hard-coded outside the tokens:
  - In `index.css`, no rule outside the `@theme` block and the light block holds a color literal: no hex, `rgb()`, `rgba()`, `hsl()` or color name other than `transparent` and `currentColor`. The text inside the `data:` URL of `body::before` doesn't count.
  - The client's `.ts` and `.tsx` files hold no color literal and no Tailwind palette color class (`white`, `black`, `zinc-…` and the like). The only exceptions are tests, `components/CodeEditor.tsx`, where Monaco needs hex, and the 2 `theme-color` values in `lib/theme.ts`, because a meta tag can't read a CSS variable. A unit test checks that those 2 values equal `--color-bg-primary` in each block.
  - A unit test scans both, in the style of `cleanupC2FocusOutline.test.ts`.
  - In dark, every replaced value draws the color it drew before. The 1 exception is the dialog background, which moves from `rgb(10, 10, 12)` to `rgb(9, 9, 11)` at 96% alpha.
  - This is checked in a browser test in dark, through computed styles: Submit's text color is `rgb(9, 9, 11)`; the Leave dialog's overlay background is `rgba(6, 6, 7, 0.8)` and its panel's background color (`ConfirmDialog` renders `.ui-dialog`) is `rgb(9, 9, 11)` at alpha 0.96; a hovered `.ui-line-control` without focus has a bottom border of white at alpha 0.18 (the later `:focus` rule wins at 0.32 when it has focus); the open room menu's shadow color is `rgba(0, 0, 0, 0.4)`. Colors are parsed, not compared as strings. The scrollbar thumb and the interviewer line highlight are covered by the unit scan only.
- **AC-G14.** In the light theme, each page and dialog draws light surfaces. This is checked in a browser test at 375 and 1280 px:
  - The body's background is `rgb(255, 255, 255)` and its text color is `rgb(24, 24, 27)`. The pages are Home, the Join page, the invite code page, Problems, the Solver in both room types, Status, Privacy, Terms and Not found.
  - Submit and Home's create button have the background `rgb(9, 9, 11)` and the text color `rgb(255, 255, 255)`.
  - The overlay behind the Leave dialog is `rgba(9, 9, 11, 0.32)`.
  - The open room menu has the background `rgb(250, 250, 250)`.
  - A notice has the background `rgb(250, 250, 250)`.

### Light mode: editor

- **AC-G15.** In the light theme, the editor uses the light editor theme `codeshare-light` (base `vs`). In the dark theme, it uses `codeshare-dark`. It mounts with the theme of the page, so a light page never shows a dark editor first. A component test checks the theme name the editor gets at mount. In a browser test, the editor's computed background is `rgb(255, 255, 255)` in light and `rgb(9, 9, 11)` in dark. Every color in both editor themes is a 6- or 8-digit hex value, and both color maps have the same keys. This extends the unit test from AC-L31. Amends AC-L31 for the light theme: your own selection there is a translucent dark highlight in the light theme's text color (`#18181B1F`), not white and not red. It follows AC-L31's rule: the text color plus alpha `1F`. A browser test checks that the selected range's background isn't red and isn't white. Each light syntax color is at least 4.5:1 on `#FFFFFF`, and the light line numbers are at least 3:1 (unit test). The dark syntax colors aren't checked.
- **AC-G16.** When the theme changes while the editor is open, the editor switches its theme at once, with no reload. The code and the partner's cursor stay. This is checked in a browser test: type code, switch the device setting with no stored choice, read the editor background, and check that the code is unchanged.
- **AC-G17.** Remote cursors stay visible in the light theme. With 2 people in light mode, these hold in a browser test, through computed styles:
  - The partner's cursor line (`.remote-cursor`) has the partner's light presence color.
  - The partner's name label has the text color `rgb(255, 255, 255)` on that presence color.
  - The partner's selection (`.remote-selection`) has a background with an alpha above 0 and the presence color's hue.

### Light mode: the toggle

- **AC-G18.** The theme toggle is an icon-only button:
  - Its accessible name is "Dark mode" and its tooltip is "Dark mode".
  - It has `aria-pressed="true"` while the page is dark, also when it follows a dark device, and `aria-pressed="false"` while the page is light.
  - Its icon is a moon while dark and a sun while light, hidden from screen readers.
  - A click, Enter or Space switches to the other theme and stores it as the choice. Focus stays on the button.
  - It's at least 24 by 24 px.
  - It sits in the full header, right before the "?" Help button, and at the right end of Home's top bar.
  - After a reload, the page opens in the stored theme.

  Amends AC-L22a: its list of measured buttons adds the theme toggle in the full header at 1280 px and on Home at 375 and 1280 px. This is checked in a browser test.
- **AC-G19.** In the menu header, the compact bar gets no new control. The "Room menu" holds "Dark mode" as its last item, after Help:
  - It's a `menuitemcheckbox` with `aria-checked="true"` while the page is dark, and it shows a check mark while checked.
  - A click, Enter or Space switches the theme and stores the choice. The menu stays open, and focus stays on the item.
  - The arrow keys, Home and End reach it.

  Amends AC-H3a (the menu's items) and AC-L23 (End moves to this item). This is checked with component tests and with a browser test at 375 px.
- **AC-G20.** These pages have no theme toggle: the invite code page, the Join page, the join failure page (AC-M11), Status, Privacy, Terms, Not found and the room error page. They follow the stored choice and the device setting. This is checked in a browser test. With a stored `light` choice and a dark device, /status, /privacy, /terms, a Join page and an unknown path draw a light body and have no button named "Dark mode". Component tests check that the invite code page, the join failure page and the room error page have no such button.
- **AC-G21.** The header still fits with the toggle. Amends AC-H3f: the theme toggle is one of the header items it checks. Every AC-H3d, AC-H3e, AC-H3f and AC-M16e check passes with the toggle at every width and in every state those criteria list, AC-H3f's disconnected state included. AC-H3d's check includes the `menuitemcheckbox` item. The widths where the menu header starts (840 px and 1280 px) don't change.
- **AC-G22.** The choice belongs to 1 person in 1 browser. Nothing about the theme reaches the server: no socket event, HTTP request or room state field. A toggle doesn't change the partner's theme. This is checked with a component test (a toggle sends no socket event) and a browser test with 2 browser contexts: 1 switches to light, and the other keeps `data-theme="dark"`. The browser test records `page.on("request")` and the socket frames during the toggle and finds none.

## Rules that must hold

R-1 to R-13 come from the earlier spec with the same numbers. R-3 is amended by R-22.

- **R-1.** The server stays the only source of room state. Every new shared value is set on the server, sent in room state, the join payload or an event, and validated with Zod on both sides. A new room state field is also added to the client's sync field list and to the server's stored-room serialization with a default.
- **R-2.** Every new or changed socket payload and HTTP response has its type and schema in `packages/shared`. Event names come from `SocketEvents`.
- **R-3.** A notice never replaces state. A person who joins late, reloads or misses a notice still sees the correct problem, timer, run status, import setting, hints, shown solution, AI chat and last scorecard from the server (see R-22).
- **R-4.** Role checks stay on the server. Hiding a control on the client is never the only guard.
- **R-5.** The server still sends a result or an error for every request, so no client stays locked.
- **R-6.** No provider name, status code, stack trace or internal error text reaches the client.
- **R-7.** Every dialog uses the shared dialog component. No new hand-rolled dialog.
- **R-8.** Every dynamic message is announced: errors with `role="alert"`, the rest through a polite live region. Every icon-only control has an accessible name.
- **R-9.** Colors, radii and font sizes come from the tokens in `index.css`. No new hard-coded color.
- **R-10.** Every animation is covered by the reduced-motion rule.
- **R-11.** Display names are rendered as text nodes, never as HTML and never inside generated CSS. Presence fields read from other clients are validated before use.
- **R-12.** A task may change an existing assertion only where its own criterion changes that behavior, and it changes nothing else in that test. A task that renames text or adds a confirm step also updates the Playwright spec lines that depend on it, in the same pull request.
- **R-13.** A notice only fires from an event that says the thing happened now. Room state sent on a join, a reload or a reconnect never produces a notice.
- **R-14.** Leave room removes the user from the room at once. Only a disconnect without Leave room holds a seat for the grace period. No code may expect a user who pressed Leave to still be in `room.users`.
- **R-15.** Every message that tells a person how long to wait before they can try an action again (a rate limit or a busy service) uses the shared formatter from AC-L2a and shows no count of seconds. This rule doesn't cover the fixed runner error of AC-F8, the fixed text "The room is unavailable right now. Try again shortly." (AC-L2c, AC-M12e), a live countdown (AC-L37b), a time span that already passed or is configured (AC-M8b, AC-L29a), or the scorecard duration (AC-M18c).
- **R-16.** New and changed text uses the terms of AC-L7: "Go to Home" for a link to Home, "Status" for the Status page, "Interview" for the mode, sentence case for titles, buttons and labels, and a period at the end of a full-sentence error.
- **R-17.** Browser checks. A criterion about size, position, overlap, clipping, opacity, color, font or focus visibility, or one that depends on a real library (react-resizable-panels, Monaco), is checked in a browser test against real boxes and computed styles. A class or token assertion, or a unit test with the library mocked, can add to it but never replaces it.
- **R-18.** CSS classes. A new `.ui-*` rule goes inside `@layer components` in `index.css`. Monospace text uses `font-mono`, and no class uses the `font-[var(...)]` form. A new icon-only button uses the shared icon button class from `apps/client/src/lib/iconButton.ts`.
- **R-19.** The Solver page keeps exactly 1 h1, the problem title. A heading added to the Solver page or its panels starts at h2 and skips no level.
- **R-20.** The code runner's health never decides readiness or startup. No breaker state, key check or shared runner state changes the `/api/ready` answer, and no runner check delays the server's start.
- **R-21.** Solution privacy. The solution text leaves the server only in `solution:revealed` and in a join's `problem:loaded`, and only in an interview room whose current problem the interviewer showed. Every other event, room state and HTTP response says whether a solution exists with `hasSolution` only. A new payload with problem data uses the public problem type, which has no `solution` field. During a deploy, an instance of the earlier release still sends the full problem, so the rule holds once every instance runs this release.
- **R-22.** Join data. A person who reloads or joins late also gets the hint texts, the shown solution, the AI chat and the last scorecard. What a person gets on a join, reload or reconnect (room state, the join's problem load, the join's AI chat) never makes a notice, an announcement, an unread count, a tab move or an open dialog.
- **R-23.** Seed data fixes. A change to seeded problem data goes into the seed fixtures and into an SQL migration that sets the same values on existing rows, because deploys run only the migrations and the seed skips existing slugs. A unit test compares the migration's values with the fixtures.
- **R-24.** Focus after an action. When an action or a state change removes the control that has focus, focus moves to its replacement, back to where it came from, to a named element in the same area, or to the top of the page (AC-L4). It never stays on the page body. Each criterion that removes a focused control names the target.
- **R-25.** Browser tests in CI. Every pull request of a task runs the browser tests in CI (the job `Browser tests`). A task with a browser-test criterion adds or updates its spec file in `e2e/tests`, and its pull request isn't ready until that job passes. A worker with Docker also runs `pnpm e2e -- <spec>` before and after the change. A worker without Docker relies on the CI job. No task edits `.github/workflows/`.
- **R-26.** Theme colors. Every color works in both themes. A color comes from a token that has a value in the `@theme` block and in the light block of `index.css`, or from `color-mix()` of such a token. A new token gets both values in the same pull request. A new text or UI token joins the contrast test for both themes (AC-G11). This extends R-9.
- **R-27.** Section lines. A line between 2 sections of a page uses `--color-border-section`. A line inside a section uses `--color-border-subtle` or `--color-border-strong`.
- **R-28.** Theme in browser tests. `e2e/playwright.config.ts` emulates `colorScheme: "dark"` for every test, so existing browser tests keep checking today's colors. A test about the light theme sets `colorScheme` or seeds the stored choice itself.

## How each kind of criterion is tested

The client unit tests run without CSS and mock the panel library and the editor, so they can't measure size, layout or the real library. The earlier job's tests passed while such criteria failed.

- **Behavior and text:** Testing Library component tests at the page or component boundary with the mock socket, and server unit and integration tests for server behavior.
- **Size, position, overlap, color, font, focus visibility and real-library behavior:** browser tests (R-17), which run in CI on every task pull request (R-25).
- **Seed data:** a unit test that compares each data migration with the seed fixtures (R-23).
- The per-area test notes in `design/<area>.md` list the existing assertions that change (R-12) and the test kind for each group of criteria.

## Out of scope

### Solution privacy, state after a reload, and hints

- The scorecard's wording for Collaboration peers (the scorecard half of extra defect 10). The owner put the scorecard's layout and text in area F. The AI panel half is AC-L30b.
- A private view of the solution for the interviewer before the reveal. The report recommends keeping today's behavior, and decisions.md asks for none.
- A message to the partner when a request they didn't answer expires (decision M8: the card only closes).
- "The other participant left before answering. Request the hint again." stays an error notice. No finding or decision changes it.
- A change to the AC-F57 running text, and a Help guide per room mode (decision L29).
- Removing the AI interviewer from Collaboration rooms (decision L30).
- What the AI model says in its replies, for example calling a peer "the candidate". That's model behavior.
- A hint request that survives a reload or a disconnect. When the requester or the approver disconnects and fewer than 2 people stay connected, the server cancels the request (`cancelHintRequestOnDisconnect`, `apps/server/src/models/hintRequests.ts:176`), as today. No decision changes this.
- A resend of a lost `solution:revealed`. If the Redis adapter drops the broadcast, the candidate sees the text only after a reload (AC-M4a), because the interviewer's button is disabled once the solution is shown (AC-L52a).
- Minor findings already fixed at main (checked at 134e5f3):
  - t02-notices, all 3: the overlay sits at the bottom with pass-through clicks and the room error has a dismiss control; both regions have `aria-atomic="false"`; the stack is `z-[15]`, below the dialog overlay at 20.
  - t06-server-room-events: a pick sends all 3 pick fields or none.
  - t14-interview-confirm, all 4: both confirms close when their guard fails; the End confirm lives in `SolverPage`; the reveal notice checks the shown problem; the text says "Show the solution again."
  - t10c-e2e-run-result: the overlay is at the bottom, raised above the phone action bar.
  - t24-solver-controls, both: unclosed and double-backtick spans are handled; the streaming text is outside the live region.
- d1-notice-bottom is the same defect as M9 and is covered by AC-M9a.

### Joining, leaving and presence

- Minor findings already fixed at `main`: t04-routes-shell (both entries), t03-forms (both entries), t11-invite-share (the repeat "Copied" announcement, and the waiting banner's invite link, which now uses the route code; the header half is AC-NA2), and t18-join-info (round 1 and round 2, the apostrophes).
- H2 options B and C, and closing the room at once when the last person leaves (decisions H2 and H2-b).
- L6 option A, a data router that asks "Leave this room?" on Back (decision L6).
- The Help guide's hint and AI lines (L29) belong to area D.
- Closing the leaver's open editor connection at the leave. The Yjs token rotation only blocks new editor connections. The client closes its own editor connection when the page goes Home (`YjsProvider.tsx:111-115`), so only a changed client could keep editing until that connection closes. No decision asks for a server-side close.
- Reverting the t11-invite-share changes to `NoticeStack` and `NoticeProvider`. Later work (the c2 and d1 cleanups and `<Notice>`) relies on the hidden alert region and `registerBoundAlert`. The test half of that entry is AC-NA1.
- Stopping the AI interviewer when the last person leaves. H2-b keeps an empty room for up to 30 minutes, and a runner that is on keeps its session there within its message cap (spec writer default, listed in SPEC.md).
- Changing the Join page's "<host> invited you to pair on a problem." line after the host left. The line names who sent the invite, which stays true.
- A client timeout for a join that never gets an answer. The cause is on the server: the access check before an event has no deadline, and the database pool sets no query timeout (`packages/db/src/pool.ts`). No finding or decision asks for a new time limit.

### Code runner, run limits, Status and fonts

- The H1 owner action: the RapidAPI subscription, a valid key as a new version of the Judge0 secret, and a new revision. It isn't a code change.
- Deploy-time items: the continuous deploy switch and a new production invite.
- M1-c: the per-IP limit of 30 runs per hour stays as it is. This includes the per-IP run that the L43 race uses.
- M1-d: showing "N of 20 runs left" in the room. Decided for a later job.
- Giving back a site daily run for an attempt that never reached Judge0 (report option 3). M1-b chose only to skip the reserve while the breaker is open. This is the part of extra defect XC1 that stays open.
- A periodic runner probe. M2-d chose a startup check only.
- A new badge label for a rejected key. M2-a keeps "Outage", and the reason stays in server logs.
- Opening the breaker at once on 401 or 403, or a longer reset for it. No decision asks for it.
- Extra defect XC5, no real self-hosted Judge0 mode (fixed RapidAPI host header, no `X-Auth-Token`). No decision asks for it.
- The monospace class fix (B-x2) and measuring the header again after the fonts change. Both are area B's.
- The other L1 options (allow Google Fonts in the policy, or drop the fonts). The owner chose to host them.
- The latin-ext subset. L1 names 4 files, so letters outside latin (for example "ł" or "ş" in a display name) use the fallback font.
- A key tag on the shared runner state, so an instance with another key can't overwrite it. During a rollout that changes the key, old and new instances can write in turn until the old ones stop; AC-M2d states the last-write-wins rule. No decision asks for more.
- Monaco's font measurement after the hosted fonts load (`CodeEditor.tsx:156-160` measures again after `document.fonts.ready`, which can resolve before JetBrains Mono starts loading). That file is area E's (e02).
- Minor findings in my sections, all fixed at `main` 134e5f3:
  - t10 `ResultsPanel.tsx:38` live region: the running status has `role="status"` (`ResultsPanel.tsx:44`).
  - t10 `roomSocketBindings.ts:321` starter field: `executionStartedBy` is in `RUN_FIELDS` (`roomSocketBindings.ts:53-57`) and in `LOAD_FIELDS` (`roomStateOrder.ts:20`).
  - t10 `roomSocketBindings.ts:404` lost pick notice: the pick check compares the shown problem id (`roomSocketBindings.ts:425-427`).
  - t10 `10-problem-flow.spec.ts:40` race: `goToSolver` retries until the Solver shows (`e2e/support/app.ts:119-131`).
  - t17 `SolverPage.tsx:275` Retry: Retry calls Submit when the last run was a Submit (`SolverPage.tsx:457-462`).
  - t17 `ResultsPanel.tsx:102` Status link: it opens in a new tab (`ResultsPanel.tsx:104-111`).
  - t17 `SolverPage.tsx:66` collapsed Results: a runner error calls `revealResults()`, which expands the panel (`SolverPage.tsx:178-181`).
  - t17 `roomReducer.ts:240` stale result: a stale `EXECUTION_RESULT` keeps `isRunnerUnavailable` (`roomReducer.ts:252-256`).

### Room header, layout and control sizes

- H3 option B (a full header redesign that fits from 640 px), a 2-row phone header, and names in place of avatars in the menu header. The owner chose option A, dropping the text, and avatars.
- Type-ahead in the room menu (L23 option b). Nobody reported it.
- Moving the AI chat column to 1024 px, or a third resizable panel (L47 options b and c). The owner kept 768 px.
- Exempting links inside a sentence from AC-F35 (the other L20 choice). The owner chose padding.
- The header browser checks don't cover the AI interviewer on or a partner who is offline. With the AI on, End leaves the header, so the AI-off state is the widest. The browser tests' reconnect grace period is 1.5 s (`ROOM_GRACE_PERIOD_MS` in `e2e/playwright.config.ts`), so an offline partner is removed before a check can finish reliably. Component tests cover the offline avatar and the offline line.
- The theme toggle in the header and the "Ended" label. Area G places the toggle and runs the AC-H3f checks again with it. Area F's task f02 adds "Ended" and runs the AC-H3f checks in the ended state.
- Other unlayered rules in `index.css` (`.fade-up-in`, `.solver-resize-handle`). Area E owns them (L33, M10).
- `components/ProblemSelector.tsx` is used only by its own test. This part doesn't change it. The problem list is in `pages/ProblemsPage.tsx`.
- Minor findings already fixed at 134e5f3:
  - t05-base-styles entry 1: `cleanupC2FocusOutline.test.ts` scans the sources for `outline-none`, `outline-hidden` and `outline-0`. Entry 2: the comment exists at `index.css:87-88`. AC-L20 changes that comment.
  - t01-dialog-base entry 1: `Dialog.tsx` keeps a stack of open dialogs, and only the top one handles Escape and Tab. Entry 2: `ImportDialog.tsx` keeps a mounted `role="status"` region and shows a failure in its own `role="alert"`.
  - t22-home-copy entry 1 is a note about an earlier task's file list, not a code defect. Entry 2: the mode description in `Select.tsx` uses `whitespace-normal`.
  - t20-problem-filters entry 1 was fixed by moving focus to the Category control. AC-L14 replaces that approach. Entry 2: Clear filters moves focus to the search box.
  - t13-timer round 1 entries 2 and 3, round 2 entries 1, 2, 4 and 5, and round 3 are fixed (the outside-click and focus-out close, the menu surface style, the header End error notice, the disconnected menu End, and the cleared error before a header End).
- Still open and covered here, not out of scope: t13-timer round 1 entry 1 and its round 2 repeat (the Target button moved into the menu, but "/ N min" still crowds the phone header). AC-H3b and AC-H3f cover it. t28-browser-tests is AC-NB1.

### Solver and Problems page

- L34 (mixed characters when 2 people type at the same spot): accepted as the editing library's normal behavior, no change (decision L34).
- Removing custom test cases (decision L42). The L42 work only links the error to its field. The error texts, including the one for an empty field, don't change.
- The light editor theme, the light accent value that the resize handle line reads, and the resting strength of the section line. Area G owns them (the owner's light mode and section lines additions).
- Remembering panel sizes or the collapsed state across a reload. Panels open after a reload, as now (AC-XE2 only makes the labels match).
- A patched y-monaco, an `examples` database column, and a client list of problem slugs. The decisions picked the plain fixes.
- Work that other areas own and that touches the same screens: the Solver h1 (L28, area B), icon button widths including the panel toggles and "Dismiss notice" (L22, area B), the phone tab focus outline (L41, area B), the `.ui-*` CSS layer and the monospace class (B-x1, B-x2), the page change focus reset (L4, area A), the switch dialog text (L57, area D), and the Problem tab coming forward for a stored hint (M9, area D).
- minor-findings entries in this area that are fixed at `main`:
  - t09-cursors: the header-scoped lookup at `00-room-lifecycle.spec.ts:74`, and the idle name label (AC-D2).
  - t21-import-flag: the Import dialog reset on `canImport` (both pages), and the stronger reconnect and invalid-flag tests.
  - t23-help-shortcuts: all 5 (chat input Enter, `event.repeat`, the `aria-modal` guard, `addAction` with disposal, the 24 px Help button).
  - t25-solver-phone, both rounds: the Show solution confirm lives in the page's dialogs; the phone bar's AI button is accepted by D4; the toolbar test asserts controls by test id; the media query no longer uses range syntax (its exact value is AC-NE1). The hint in a hidden Problem tab is covered by AC-D3 and area D's M9.
  - t27-titles-labels: the separator names, the AccessGate page titles, and the Join form wait in the label sweep.

### Interview room

- M16 options B and C (a summary or a scorecard without the AI). Decision M16-b: "Ended" locks nothing, so picks, edits, Run, Submit and Show solution keep working after the end. This also settles extra defect 7.
- M17 options B and C. An interview room holds 1 interview.
- M18: a list of every problem picked, and Correctness across all problems (decision M18-b). The other scores are unchanged.
- M19 options A and C (`role="log"` on the message list).
- M20 option C (an off that keeps the chat). The toggle limit stays 10 per hour per IP, shared by on and off (decision M20-b).
- t07-server-timer entry 2: the target keeps the toggle limit's value, per D5, which stays temporary (decisions.md, D5 note under M20).
- L51 option B (a server deadline for the target).
- L55 option B (counting AI messages that arrive in interviewer state, for a runner takeover). No cause was found for the missing badge, so only its test is added.
- Area B owns the header layout and the timer's position (H3, L25, L48); f02 runs the AC-H3f checks for the ended state (AC-M16e). Area B also owns the AI column width and empty-state scrolling (L47), and the summary row at 375 px (L58).
- How a browser draws 2 or more spaces in a code span. HTML shows them as 1 space; AC-NF5 only stops the client from dropping characters, which is what the c3-cleanup entry asked.
- Area D owns keeping the scorecard and the chat across a reload (M3 to M5), the Collaboration copy in the AI panel (L30), and the switch dialog text (L57).
- Already fixed at main, so no criterion: t07-server-timer entries 1, 4 and 5, and entry 3 except the End text in AC-NF1; t08-server-info entries 1 and 3; t15-scorecard round 1 (both entries) and round 2 entries 1 and 2; t16-interview-chat entries 1 to 4.

### Section lines and light mode

- A theme per room, more themes, and a theme setting on the server or in room state (the owner's words).
- Changing the theme live in the other open tabs of the same browser. Those tabs read the stored choice on their next load.
- A way back to "follow the device" after a toggle. The toggle has 2 states (AC-G8, AC-G18).
- A theme toggle on pages without the room header or Home, the invite code page included (AC-G20).
- A `::selection` rule. There's none at 134e5f3, and the browser's default highlight works in both themes.
- The noise texture (`body::before`). It holds no color literal and stays the same in both themes.
- Tailwind's own shadow utilities (`shadow-sm`, `shadow-lg`). They keep Tailwind's shadow color, which works in both themes.
- The contrast of the dark editor's comment color (3.71:1) and line numbers (3.0:1). No finding asks for it.
- Raising the inner lines (`--color-border-subtle`). The owner asked that they stay fainter.
- Forced colors, high contrast and print styles. A Help guide line about the toggle.

## Design

The design and test notes are in 1 file per area, next to this spec. A task's note names the file to read.

| Task ids | Area | File |
|---|---|---|
| `d..` | Solution privacy, state after a reload, hints, Help text | `design/D.md` |
| `a..` | Joining, leaving, presence, Home, the invite code page, wording | `design/A.md` |
| `c..` | Code runner, run limits, Status data, readiness, fonts, Privacy text | `design/C.md` |
| `b..` | Room header, layout, control sizes, dialogs, Status and legal page layout | `design/B.md` |
| `e..` | Solver panels, editor, test cases, Problems page, problem data | `design/E.md` |
| `f..` | Interview timer, End interview, AI interviewer, scorecard | `design/F.md` |
| `g..` | Section lines and light mode | `design/G.md` |

Shared points:

- **Order.** Many tasks edit `SolverPage.tsx`, `roomSocketBindings.ts`, `roomReducer.ts` and the shared types, so `tasks.json` orders every 2 tasks that share a file. `d01-solution-privacy` runs first.
- **Fonts before the header.** `c01` hosts the fonts, `b01` and `b02` fix the CSS layer and the monospace class, and only then `b03` measures and sets the header widths.
- **Roadmap order.** `roadmap-order.json` in this folder holds the public NeetCode 150 order per category (source and date inside the file). `e07` uses it and makes no web request.
- **CI.** Before the first task starts, the orchestrator adds a `Browser tests` job to the workflow for pull requests into `longrun/**` (R-25), and points the container smoke step's code runner address at a local address. No task edits the workflow.
- **Browser test files.** New spec files in `e2e/tests` use these number ranges, so 2 tasks never pick the same name: area B 80 to 89, E 90 to 99, A 100 to 109, C 110 to 119, D 120 to 129, F 130 to 139, G 140 to 149.
- **Stored rooms.** A new room field gets a default and no schema version bump, so rooms written by the release before this one still load.

## Owner decisions (2026-12-13)

The owner approved this spec on 2026-12-13.


- H2: Leave frees the seat at once. An empty room stays until the idle cleanup.
- H3: the overlap is fixed, and the menu header is used below 840 px in Collaboration rooms and below 1280 px in interview rooms.
- M1: runner failures don't count toward the room's 20 runs.
- M2: the runner's state is shared between instances, and the Status headline follows the worst badge.
- M3, M4, M5: hints, the shown solution, the AI chat and the last scorecard come back after a reload.
- M16: End with the AI off ends the interview with no scorecard and says so.
- M17: the AI can't start after the interview ended.
- M18: the scorecard's duration is the whole interview.
- M20: the AI interviewer can be turned off, and Start asks first. Turn off clears the chat and the scorecard for both people, and the confirm says so.
- L1: the fonts are hosted on the site.
- L10, L11, L26, L51: all 4 change (search scope, roadmap order from the public NeetCode list, a joined notice, a target reached notice).
- Section lines: 1 px lines at 18% (white in dark mode, dark in light mode) separate the header, the waiting banner, the problem panel, the code area and the test cases area. Lines inside a panel stay fainter.
- Light mode: the site follows the device's setting by default, and a toggle in the header and on Home switches it. The browser remembers the choice per person.
- L34 is accepted with no change. Removing custom test cases, showing the runs left, and a "Leave this room?" question on browser Back are left for later jobs.
- Every other choice follows the recommendation the owner accepted, as written in the criteria.

Defaults the spec writer chose where no decision existed (the owner can change them at approval):

- A failed Leave keeps the person in the room with an alert (AC-XA7).
- The reconnect tokens are kept per room with no fallback to the old keys (AC-XA5).
- In an interview room, the next new person becomes the interviewer after the interviewer left, as before. With H2 this now happens at once, not after the grace period.
- Leave room while the page is disconnected goes Home at once, and the seat is held for the grace period (AC-H2k).
- The theme toggle has 2 states, light and dark. After the first use the site keeps that choice and no longer follows the device.
- The invite code page has no theme toggle. It follows the stored choice or the device.
- Below 640 px the header shows no "Reconnecting" text. The reconnect banner says it.
- After the interview ended, the target text is hidden below 640 px so the "Ended" label fits.
- A hint request doesn't survive a reload or a disconnect of either person, as before.
- An AI interviewer that is on keeps its session in an empty room until the idle cleanup, within the session's message cap. No criterion changes this.

## Open decisions

None.
