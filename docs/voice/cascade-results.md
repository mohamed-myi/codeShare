# Streaming cascade results

Base `11319f00b708f6958c59aaf3e645d7a463192e86` on `poc/voice-cascade`. All reported runs used local peers. There were no live trials, purchases, deployments, cross-arm comparisons or hiring evaluations.

## Reproduce offline

Use Node 22.21.0, pnpm 10.32.1 and Docker. The e2e runner creates its own PostgreSQL container and runs the app with local service doubles. No developer account or provider keys are needed.

```sh
pnpm install --frozen-lockfile
pnpm --filter @codeshare/shared build
pnpm --filter @codeshare/db build
pnpm exec playwright install chromium
pnpm --filter @codeshare/server exec vitest run src/services/voice --reporter=verbose
pnpm --filter @codeshare/client exec vitest run src/voice
pnpm e2e 132-voice 133-cascade
pnpm e2e 134-cascade --repeat-each=3
```

In a running development app, create a solo collaboration room, choose Python Two Sum, turn off the existing interviewer and append `?voiceLab=1` to the desktop solver URL. Select Streaming cascade and a scenario. Leave live unchecked. Choose a replay WAV or allow microphone access and start speaking. Offline recognition follows a script after the first nonzero frame. Use the generated fixtures in [e2e/support/cascade.ts](../../e2e/support/cascade.ts) for repeatable input. Stop before exporting. Start again for a fresh trial.

The offline peer uses two authenticated loopback WebSockets, scripted Flux messages, a deterministic coach transport and actual speech generated in memory. The pinned development dependency `@echogarden/espeak-ng-emscripten@0.3.5` (GPL-3.0) avoids a system speech executable, stored audio and network TTS. It loads only in simulation. Review licensing before redistributing it.

## Live setup for a separately authorized trial

Use a trusted local development instance with an explicit allowed browser origin. On macOS run [the one-time setup](README.md#one-time-voice-keys-for-macos). On Linux mount read-only credential files at `/run/secrets/cascade-deepgram` and `/run/secrets/cascade-openai` on the server, outside the repository. Do not use environment variables, query strings or browser configuration for keys. Check provider retention and billing policies before opting in. Select the live checkbox and review destinations before Start. Missing credentials fail the trial. The app makes no fallback to simulation.

The existing authenticated room socket carries the provider-specific `cascade` and `cascade:reply` events in development or test. Session IDs are scoped to the connected socket, current solo seat, room and selected problem. The server checks membership during capture, before inference and before publishing, monitors joins and stops after 15 minutes. Limits include eight sessions per process, three unsettled analyses per trial, twelve outstanding input packets and eight seconds of buffered playback. Binary snapshots are chunked below the existing socket event limit. The voice feature adds no persistence. Existing room and editor storage remains unchanged.

## Protocol and evidence boundaries

- [Flux recognition v2](https://developers.deepgram.com/docs/flux/quickstart) and [TurnInfo](https://developers.deepgram.com/reference/speech-to-text/listen-flux) use `flux-general-en`, mono 16 kHz linear16, 80 ms packets, eager confidence 0.5, endpoint confidence 0.85 and 4000 ms forced endpoint. The browser separately detects speech in 20 ms frames with RMS 0.015 and two voiced or ten quiet frames.
- [Flux TTS voices](https://developers.deepgram.com/docs/flux-tts/voices), [v2 client messages](https://developers.deepgram.com/docs/flux-tts/client-messages) and [server messages](https://developers.deepgram.com/docs/flux-tts/server-messages) specify `flux-sienna-en` on `/v2/speak`. Both sockets must report Connected. Speak and Flush follow confirmed EndOfTurn. SpeechStarted and SpeechMetadata bracket binary PCM. Interrupt retires that socket because the audio itself has no generation tag. Only questions acknowledged after full render enter history. Interrupted fragments are omitted because precise word alignment is unavailable.
- The shared VoiceCoach uses `gpt-6-luna` with reasoning effort set to `none`, 96 completion tokens, the common prompt and no automatic retries. Deepgram receives input audio and reply text. OpenAI receives the public prompt, code, aggregate run results, transcript and heard dialogue. The driver never reads hidden cases or solution fields.
- The AudioWorklet marks first non-silent output at render time. Substantive questions have no separate filler stream. Social replies do not produce an answer mark. These measurements exclude physical speaker latency. Test diagnostics separately measure the scripted STT endpoint, coach and first synthesized PCM. The timing export stays on the browser clock.

## Verification

- TDD began with missing module failures and a disabled provider option in Chromium. Additional red tests exposed a retracted partial reaching synthesis. The fix cancels pending drafts on an empty final or a backchannel rewrite while leaving actual overlapping acknowledgments alone.
- `pnpm verify` passed with 4,479 passing tests and 255 Redis-dependent skips. The earlier `pnpm test --force --concurrency=1` passed with 4,468 passing and 255 skipped before eleven additional regression checks. The 30 server files containing skips were run separately against the repository's disposable Redis 8 image with one worker and required Redis access. All 290 checks passed, including the 255 previously skipped. The container was removed. Final focused voice runs passed 26 server and 12 client tests. `pnpm build` passed all five tasks with Vite's large-chunk warning.
- `pnpm test:harness` passed 26/26 under a Linux child subreaper. The first run passed 25/26 because PID 1 left an exited descendant visible to the process-group timeout test. The retry used a parent with `PR_SET_CHILD_SUBREAPER` and waited for orphaned children. No harness changes.
- Chromium tests 132 and 133 passed three repetitions each. An early matrix run timed out three times in the extra Yjs observer during the first quiet edit. The matrix now checks quiet edits directly through the solver revision indicator and separately uses the synchronized editor helper for both edits in the Run scenario. The [manifest](cascade-manifest.json) separates these initial attempts from repeated measurements and the final regression run.

## Local measurements

Each cell lists the three raw trials in order. All durations are milliseconds. Slashes separate the initial question and correction in one trial. Early counts analysis starts during detected speech. Unanswered counts energy endpoints without a subsequent answer in the shared summary, including an intentional pause, quiet request or acknowledgment. Spoken yield runs from the second input onset to the first silenced mark.

| Scenario | First sound | First substantive answer | Early | Unanswered | Spoken yield |
| --- | --- | --- | --- | --- | --- |
| correction | 370, 346, 170 | 370, 346, 170 | 2, 2, 2 | 0, 0, 0 | — |
| pause | 510, 431, 411 | 511, 431, 411 | 1, 1, 1 | 1, 1, 1 | — |
| acknowledge | 345, 286, 235 | 345, 286, 235 | 1, 1, 1 | 1, 1, 1 | — |
| interrupt | 250/200, 180/108, 292/177 | 250/200, 180/108, 292/177 | 1, 1, 1 | 0, 0, 0 | 224, 203, 171 |
| edit | 309, 236, 260 | 309, 236, 260 | 2, 2, 2 | 0, 0, 0 | — |
| identifier | 230, 396, 361 | 230, 396, 361 | 1, 1, 1 | 0, 0, 0 | — |
| clarify | 200, 265, 220 | 200, 265, 220 | 1, 1, 1 | 0, 0, 0 | — |
| quiet | 1209, 1481, missing | 1209, 1481, missing | 1, 1, missing | 1, 1, missing | — |

For the separate button runs, export yieldMs was 11, 11 and 7 ms. First sound and substantive latency were both 320, 331 and 200 ms. A paced local correction diagnostic measured endpoint delay 341 ms after the 1,500 ms annotated input boundary, coach work 0.43 and 1.32 ms, and synthesis startup 187 ms to first binary PCM. Those last numbers are server observations from one test. They do not measure audible output.

The repeated series completed 23 of 24 trials. The third quiet trial and a separate regression run timed out after six edits, still listening with no answer. A failing protocol test reproduced how the script missed a delayed second utterance. The peer now detects voiced PCM and four subsequent silent packets, and the browser allows for clock drift. The post-fix run through all eight scenarios passed, including quiet with first sound 350 ms and answer 350 ms after the resumed speech endpoint. Its raw data is separate under `fixed`. One pre-fix regression acknowledgement had a sound mark after a second input onset, so the summary had no aligned latency. No values were imputed.

Each completed trial had one fully rendered question. Correction began early and played the map question only. The three-second pause did not trigger an extra question. Quiet covered six edits with no answer during the requested interval. No false cutoffs were observed on acknowledgment. Spoken interruption cut off the initial question and completed the correction. The Run question used the current result. A deterministic clock test separately held the first job for two seconds and released three completions in reverse. Identifier and clarification checked exact caption content. No stale spoken question or private export field was detected by these checks.

## Limits

- The synthetic WAVs contain annotated energy bursts. The offline recognizer scripts words, endpoints and overlap relative to synthesis. It cannot establish live word accuracy, actual backchannel classification, live cancellation latency or human-perceived conversational quality. Audible onset is estimated from rendered samples. No physical loopback recording or independent listening review was made.
- The three repetitions exercise cascade alone on a shared Cloud CPU with concurrent test activity. They are unpaired. The other branches, ABC/BCA/CAB rotation, blinded 0–2 ratings, live fault rates and cost per minute remain unmeasured. Missing or unaligned latency samples stay missing. No p95 or winner is inferred.
- Future live testing needs separate authorization. Reuse the same fixture hashes, code, editor actions, gain, language, region and device across arms. Keep live results separate and disqualify stale speech or privacy leaks.
