# CodeShare Phonic 1.1 practice interviewer

Branch `poc/voice-phonic` starts at `11319f00b708f6958c59aaf3e645d7a463192e86`. This report covers the local protocol simulator. No Phonic or OpenAI requests were made. No live pairing, blind ratings, cost comparison or winner.

## Reproduction

Use Node 22.21.0, pnpm 10.32.1 and Docker with the repository's local setup. Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm --filter @codeshare/shared build
pnpm --filter @codeshare/db build
pnpm --filter @codeshare/server exec vitest run src/services/voice/phonic
pnpm --filter @codeshare/client exec vitest run src/voice
pnpm test --force --concurrency=1
pnpm build
pnpm verify
pnpm test:harness
pnpm exec playwright install chromium
pnpm e2e 132-voice 133-phonic --repeat-each=3
```

In local development use the in-memory room store. Create a solo collaboration, choose Python Two Sum, leave the existing interviewer off, and open the desktop solver with `?voiceLab=1`. Select Phonic 1.1 and leave the live checkbox clear. Use Replay WAV, then Start voice trial. The offline server recognizes synthetic frequencies, sends scripted candidate text and produces a 440 Hz playback marker with a caption. A normal microphone does not get real speech recognition offline. Stop clears captions. Export timings labels the mode and excludes content.

Generate a correction fixture outside the checkout with Node 22.21.0. Replace `correction` in the lookup with another scenario ID for other trials. The [manifest](phonic-manifest.json) lists ordered opaque IDs for three protocol repetitions per scenario, SHA-256 of the complete mono WAV, settings and cue durations. The unit tests feed its PCM in 320-sample blocks. Split fixtures restart at whole tone cycles. Recreate the starter before each run. The editor scenario additionally holds the first coach job for at least two seconds, edits twice 210 ms apart, gives a Run aggregate and resolves jobs newest first.

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { wav } from "./apps/server/src/services/voice/phonic/__tests__/wav.ts"
const manifest = JSON.parse(readFileSync("docs/voice/phonic-manifest.json", "utf8"))
const trial = manifest.trials.find(t => t.scenario === "correction")
const data = wav(trial.segments)
if (createHash("sha256").update(data).digest("hex") !== trial.sha256) throw Error("fixture drift")
writeFileSync("/tmp/phonic-trial.wav", data, { flag: "wx" })
JS
```

## Live setup for a separately authorized evaluation

Only use a local development server, a trusted allow-listed browser origin and a solo room. The endpoint is absent in production and with Redis. On macOS run [the one-time setup](README.md#one-time-voice-keys-for-macos). On Linux mount read-only server files `/run/secrets/codeshare-phonic` and `/run/secrets/codeshare-openai` outside the checkout. Do not put keys in shell variables, the browser, URLs or logs. Require approved zero retention at both providers before opting in. Phonic documents Enterprise entitlement for zero data retention. The inline config requests it with no external storage, and the shared OpenAI coach requests `store: false`. A provider rejection stops the trial. There is no downgrade or offline fallback.

Only after authorization, select the live checkbox and Start. Phonic receives audio, editor content, public prompt, run totals and tool results. OpenAI receives candidate text and the current snapshot. The code path uses the shared VoiceCoach with `gpt-6-luna`, reasoning effort set to `none`, and the common policy and transport. No client tool arguments can select code, a URL or a command. Server access uses a single-use 10-second ticket from the authenticated room socket, scoped to that socket, room, problem and origin. The ticket goes in the first WebSocket message. Join, disconnect, seat loss, room or problem change and a 15-minute lifetime limit revoke access.

## Wire contract and tradeoffs

- [Model selection](https://docs.phonic.co/docs/get-started/overview), [voices](https://docs.phonic.ai/docs/build/agents/voices) and [WebSocket guide](https://docs.phonic.co/docs/build/with-web-sockets/via-web-sockets). The sanitized agentless [config](../../apps/server/src/services/voice/phonic/protocol.ts) pins `phonic-1.1`, English and Sabrina. Tests check the outbound selection. The ready and conversation-created messages have no resolved model field. Vendor acceptance and the actual served version remain unverified.
- [STS v1, AsyncAPI 2.6.0](https://docs.phonic.ai/api-reference/conversations/conversations.md). The bridge sends config first over authenticated TLS to `/v1/sts/ws`, waits for both readiness and a conversation ID and sends base64 `audio_chunk` PCM16 frames. The response schema named `sts_audioChunkResponse` uses the wire value `audio_chunk`. The guide's `audio_chunk_response` spelling is accepted too. Web Audio resamples the supplied track at the 16 kHz graph boundary. Capture uses 20 ms frames, RMS 0.015, two voiced and ten quiet frames. The worklet caps unacknowledged input at 25 frames and output at two turns. Muting sends silence. Control and analysis never suspend capture.
- [Tool execution](https://docs.phonic.ai/docs/build/tools/how_tools_execute). One inline asynchronous `custom_websocket` analysis tool can run during speech. A session owns its call-ID set, one coach and a generation counter. Early tools can start with just the editor. New transcript evidence and editor or Run changes cancel superseded work immediately. The bridge coalesces new work for 200 ms. It returns `tool_call_output` with an application-defined `{status: "cancelled"}` for superseded calls. It uses `add_system_message` for silent context updates. Technical questions use interruptible `say` at a turn boundary so the host can verify the intended text. Public clarifications cover selected Two Sum facts. The wrap-up is a short closing.
- STS provides no audio response identifier or guaranteed partial transcript cadence. The bridge holds each output turn up to 10 seconds of PCM, checks the generation and exact assembled text, then releases the matched question or an allow-listed social line. Misaligned or differently normalized text can suppress valid speech. This adds a full synthesis turn to latency and can change native interruption behavior. Transcript-based quiet, pause and acknowledgement detection uses English cues. Synthetic partials do not establish that live ASR starts mid-sentence. A late unframed chunk faults the session.
- Start and stop timing comes from rendered worklet samples on the lab's browser clock. A tone can mark sound and silence only. Meaningful live timing requires a matched substantive utterance. The experiment has no hardware loopback, verified live word alignment, actual microphone test, vendor costs or human judgments. The detector's end includes ten quiet frames, so exported first sound is relative to that delayed endpoint.

## Offline protocol outcomes

| Scenario | Repetitions | Observed behavior |
| --- | ---: | --- |
| correction | 3/3 | Sorting work began during input. Map evidence replaced it before playout. |
| pause | 3/3 | Three-second thinking pause passed without a question. One follow-up after resumption. |
| quiet | 3/3 | A minute of silence with an edit, then one response on speech. |
| acknowledge | 3/3 | No clear or repeat on mm-hmm. |
| interrupt | 3/3 | Wait cleared output. The correction survived. Button cleared again. The injected orphan chunk produced the expected fault. |
| edit | 3/3 | Only the newest of four results survived reverse completion. |
| identifier | 3/3 | The returned question preserved seen_ids and O(n log n). |
| clarify | 3/3 | Public element-reuse constraint only. |

No stale question passed the tested gate. These assertions cover captions, tool correlation and PCM delivery. They cannot establish the semantic quality of audible vendor speech. The other arms were left untouched. ABC/BCA/CAB pairings, live spoken latency, per-minute USD, relevance and appropriateness ratings remain missing. Keep any later live results separate.

## Verification notes

The first Vitest run failed on the absent bridge. The new browser test timed out selecting the unimplemented provider. Subsequent red cases caught stale explanation selection, delayed corrections, an interrupted turn, Run invalidation and missing discard accounting.

- The forced sequential workspace run passed 4,503 tests with 255 Redis-dependent skips. Running those suites with the repository's pinned Redis 8 Alpine image on ephemeral loopback ports passed 212 tests in 25 files plus 78 in five mixed files. The mixed files included 35 already counted tests, giving 4,758 distinct passing tests. Use `TEST_REDIS_URL` pointing at an isolated test instance and `REQUIRE_REDIS_TESTS=1` to include them locally.
- The production build passed. The 43 provider server tests include 24 scenario runs. Four worklet and driver tests cover energy thresholds, queue pressure, mute, cancellation, retry and timeout.
- All 26 harness tests passed under a Linux child subreaper. In this Cloud environment the initial bare run failed the descendant process timeout assertion because an exited child remained visible. The rerun wrapped the same command with Python calling `prctl(PR_SET_CHILD_SUBREAPER, 1)` and `os.wait()` to reap orphaned children. No harness changes.
- An initial concurrent browser and workspace run timed out on starter code and lost a room during reload. Run Chromium separately. The original 132 and new correction flow both passed in isolation before the repeated measurements below.
## Chromium evidence

All 12 isolated Chromium tests passed with three repetitions each of 132, correction with editor Run and button interrupt, acknowledge, and spoken interrupt. The repeated measurements use Chromium 147.0.7727.15 in Playwright's headless Linux environment with loopback transport. All eight manifest WAV hashes were regenerated and verified. Each browser repetition starts from a fresh solo room. The agent marker lasts one second unless interrupted. The acknowledgement and wait tones start at WAV offset 1,800 ms. Each test verifies the new input onset falls inside actual playout. This fixed cue depends on deterministic offline pacing and would require interaction-relative triggering for live use.

| Offline scenario | First sound after detected end (ms) | Estimated first sound after annotated end (ms) | Yield (ms) | Other observations |
| --- | --- | --- | --- | --- |
| correction | 31, 21, 11 | 271, 221, 221 | button 1, 4, 13 | Two early starts in each initial explanation. Editor changes cleared the first marker. Interrupt targeted the Run response. |
| acknowledge | 10, 14, 10 | 220, 234, 220 | n/a | First marker played 990, 986, 990 ms. No false cuts. |
| interrupt | 10, 13, 10 | 229, 212, 210 | spoken 62, 72, 72 | First marker stopped after 563, 469, 502 ms. Only the corrected follow-up played next. |

Each row has three samples. The annotated estimate uses first sound minus first detected onset minus 1,160 ms (1,200 ms voiced interval less the 40 ms start threshold). Frame phase, resampling, main-thread delivery and device buffering affect this estimate. Button yield uses exported yieldMs. Spoken yield uses the second speechStart through the first silenced mark. All nine Phonic exports lacked meaningful answer timing and USD by design. No fault marks or stale technical captions appeared in those runs. The other five scenarios have protocol evidence only. No percentiles are reported.

The final workspace verification, build and diff whitespace checks passed. No live credentials, deployment or changes to other branches were needed for these checks.
