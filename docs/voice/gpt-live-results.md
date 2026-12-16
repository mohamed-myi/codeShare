# GPT-Live 1.1 practice interviewer

Branch `poc/voice-gpt-live` starts at `11319f00b708f6958c59aaf3e645d7a463192e86`. Only this arm was built. All evidence below uses synthetic fixtures. No vendor session, paid analysis or microphone recording was used.

## Reproduce offline

Use Node 22.21.0, pnpm 10.32.1, Docker and the pinned Playwright Chromium headless shell. From the repository root run

```sh
pnpm install --frozen-lockfile
pnpm --filter @codeshare/shared build
pnpm --filter @codeshare/db build
pnpm exec playwright install chromium --only-shell
pnpm --filter @codeshare/server exec vitest run src/services/voice/gpt-live
pnpm --filter @codeshare/client exec vitest run src/voice
pnpm e2e 132-voice 133-gpt-live
```

The e2e harness starts isolated PostgreSQL, seeds Two Sum, and uses its own local execution stub. Run it separately from CPU-intensive suites. For manual use follow the [local setup](../../README.md), create a solo collaboration room, pick Two Sum and load the desktop solver with `?voiceLab=1`. Leave the original AI interviewer off. Select GPT-Live 1.1 and leave live mode unchecked. Choose a scenario and a WAV or allow microphone input. Start, speak, edit, Run, interrupt, mute, stop and export. A fresh trial uses the current editor, so reset the starter before each comparison.

Offline speech **content is scripted**. The second RTCPeerConnection receives the supplied track. Input energy at that peer triggers the selected scenario's transcript and delegation events on the negotiated data channel. The room service runs the same VoiceCoach using a deterministic transport. Its result appears as text with a 440 Hz marker sent back over the remote audio track. The local peer does no recognition or speech synthesis. No model or voice ran in this mode.

## Live transport and opt-in

Public protocol references for the v1 Live API, checked in this session, include [Live](https://developers.openai.com/api/docs/guides/live), [conversation events](https://developers.openai.com/api/docs/guides/live-conversations), [client delegation](https://developers.openai.com/api/docs/guides/live-delegation?delegation-mode=client), [WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live) and [sideband](https://developers.openai.com/api/docs/guides/voice-server-controls?api=live).

On macOS run [the one-time setup](README.md#one-time-voice-keys-for-macos). On Linux mount a read-only OpenAI project key at `/run/secrets/codeshare-gpt-live` on the development server outside the checkout. Use HTTPS or localhost and the exact configured allowed origin. Check **Enable live OpenAI session** before Start. A missing mount, denied request or failed connection ends the trial. There is no automatic fallback. Starting can incur charges. Keep traces and payload logging disabled for live use.

* The server registers `gpt-live` on the existing authenticated room socket only in development/test. A trial UUID is scoped to that socket, room and problem. It checks origin, connected solo seat, collaboration mode and interviewer state. Local room joins/leaves invalidate immediately. A 500 ms poll checks stored state between commands. Limits include one session per room, eight per process, six opens and 2,400 chunks per socket per minute, 32 queued commands, a 16-second handshake and a 15-minute lifetime.
* The broker sends `POST /v1/live/sessions` with `gpt-live-1.1`, `marin`, storage off and client delegation. Only the broker reads `session.id` to attach `wss://api.openai.com/v1/live/sessions/{session_id}/attach`. The browser receives the SDP answer. Audio goes directly to OpenAI, which also reflects audio on the server sideband. The app ignores reflected audio. Readiness requires the sideband, peer connection, remote audio playback, open `oai-events`, `session.started` and room acknowledgement.
* Only the sideband owns live delegation. Timestamped deltas update a rolling 8,192-character transcript. The current revision, explanation and Run counts select one cancellable job after 200 ms. The shared coach uses `gpt-6-luna` with reasoning effort set to `none`, 96 completion tokens, store off, eight-second transport timeout and no retries. The full public snapshot and transcript go to the coach. Bounded editor summaries go to Live as untrusted thinking context. Empty thinking suppresses acknowledgments. Superseded or redundant requests finish silently. Only a current result gets commentary.
* Input energy uses 20 ms frames, RMS 0.015, two voiced frames and ten quiet frames. Delegation and a quiet period gate speech. An unfinished phrase gets extra time. The app gates playout locally, sends stop instructions on cancellation, checks the generation and evidence again, and monitors the muted path for residual audio. Timing marks use the existing browser clock. Stop closes media, data channel and sideband, cancels the coach, and releases the room lease.

## Interpretation

The output worklet measures first non-silent audio after the gain gate, before device latency. It cannot align a native word to a rendered sample. Test tones, commentary, transcript packets and acknowledgments never count as substantive answers. Meaningful latency, exact hardware playout, full incremental costs and cost per minute are missing. The shared unanswered counter therefore includes turns with audible markers. No audio, transcripts, source code or provider payloads belong in exported results.

Live model behavior, native interruption, jitter under load and sideband final usage remain unverified. GPT-Live can paraphrase commentary. A remote track has no per-answer identifier, so the local gate and drain check cannot prove that late native speech never crosses into a future window. The pause and backchannel rules are English heuristics. A practice interview does not score the candidate. Blind human relevance and appropriateness ratings, paired ABC/BCA/CAB runs with other arms, and a winner require a separate evaluation.

## Checks and diagnostic failures

* Tests preceded implementation. The initial red provider suites could not import the new modules and the solver had no selectable GPT-Live driver. Additional red tests covered fragmented quiet requests, unfinished turns, duplicate envelopes and stopped IDs.
* `pnpm verify` passed. The expanded `pnpm test --force --concurrency=1` passed 4,483 tests with 255 conditional server tests skipped, including Redis and multi-instance cases. That run includes 25 server and two client GPT-Live tests. The client voice directory passed all ten tests. Typecheck, lint and `pnpm build` passed. Vite warned about large chunks.
* The first `pnpm test:harness` passed 25 of 26. The process-group timeout test still saw the descendant PID. With a child subreaper, `docker-init -s -- pnpm test:harness` passed 26 of 26 without harness changes.
* The first two-test solver check passed. A diagnostic expansion run alongside CPU-heavy suites passed three of nine. The original solver test timed out reading the starter. Correction, identifier and quiet timed out locating the lab on reload, acknowledgment timed out connecting, and edit timed out waiting for Yjs sync. The new fixture now changes the solver query via browser history with the solo connection intact, uses fixed Python edit snapshots and observes output going idle. These diagnostics remain separate from the repeated measurements.
* Protocol tests use virtual time to hold the first edit job for two seconds, release stale results in reverse, replay a duplicate delegation, and verify fresh-only commentary. Socket.IO tests exercise actual room state and the local WebSocket test covers sideband loss. The external broker and coach are substituted at their request boundaries. Browser tests use real editor sync, stubbed execution, WebRTC and Web Audio.

## Offline browser observations

The [manifest](gpt-live-manifest.json) identifies each trial, WAV hash, environment and raw browser marks. Values below are in repetition order, in milliseconds except early starts. A slash separates turns within a trial. A dash means the metric does not apply.

| Scenario | Early starts | First sound after detected end | Yield |
| --- | --- | --- | --- |
| correction | 2, 2, 2 | 681, 710, 741 | 31, 29, 53 |
| acknowledge | 1, 1, 1 | 710, 700, 711 | – |
| interrupt | 2, 2, 2 | 700/735, 732/739, 670/681 | 118, 120, 139 |
| pause | 2, 2, 2 | 701, 700, 720 | – |
| identifier | 1, 1, 1 | 670, 701, 749 | – |
| clarify | 1, 1, 1 | 723, 690, 680 | – |
| edit | 1, 1, 1 | 740, 671, 710 | – |
| quiet | 1, 1, 1 | 740, 731, 719 | – |

Button yield comes from the correction export. Spoken yield uses the second input onset through silenced in interrupt. Sound is a synthetic marker. The 1,500 ms first burst ends before the detector reports speech end by design. Measured from detected onset, first speech-end marks range from 1659 to 1719 ms. This check compares digital render timing with the fixture, without acoustic loopback.

`pnpm e2e 132-voice 133-gpt-live --repeat-each=3` passed 27 of 27 in 6.8 minutes. All three baseline checks and all 24 offline trials passed. Each trial started in a fresh solo room. There were zero exported faults, zero observed stale marker starts in correction and edit, and zero premature stops in the three acknowledgment trials. The protocol checks verify question content separately. The button cue follows detected playout. The second WAV burst for spoken interruption and acknowledgment has a fixed offset, and the test checks it actually overlapped playback. For live evaluation, use interaction-relative cues with annotated speech recordings instead. These are single-arm repetitions with no paired comparison or human ratings.
