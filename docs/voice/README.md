# CodeShare voice interviewer experiment

Which architecture can think ahead during a coding explanation, hear a change of mind, then ask a timely question grounded in the latest code? This is practice interviewing. Do not grade a person or make hiring decisions.

| Branch | Assignment | Independent variable |
| --- | --- | --- |
| poc/voice-gpt-live | [GPT-Live](gpt-live.md) | Native duplex with client delegation |
| poc/voice-phonic | [Phonic](phonic.md) | Native duplex with asynchronous tools |
| poc/voice-cascade | [Cascade](cascade.md) | Streaming recognition, speculative reasoning and synthesis |

Each build starts from this exact tree. Implement only your assignment end to end, autonomously. Preserve the other drivers, comparison rules, existing interviewer, deployment and main branch. No PRs, merges, force pushes, production actions, live vendor calls or purchases. Commit and push only to your named branch. If you lack write access, keep the work in the cloud thread as a downloadable patch with tests and a base SHA. Never seek broader credentials.

## One-time voice keys for macOS

After installing dependencies, run `pnpm voice:setup` in any voice checkout. From another folder use `pnpm --dir /path/to/codeShare voice:setup`. Paste each key at the hidden prompt and press Return. Press Return on an empty prompt to leave that provider unchanged. A nonempty entry replaces the previous key for that provider. Rerun the command to update individual keys.

The development server reads the current macOS user's Keychain service `com.codeshare.voice` with accounts `openai`, `deepgram` and `phonic`. All branches share the OpenAI entry. Never pass credentials as arguments, environment variables, chat messages or repository files. To remove a saved key, use Keychain Access and search for the service name.

Answer y to check the newly saved keys with their respective providers or run `pnpm voice:setup --check` to check all saved keys later. Checks use read-only model, token and project endpoints. They cannot confirm billing, audio streaming or retention entitlements. Live mode still requires explicit opt-in. Linux servers and containers continue to use the read-only mounts documented per provider.

## Shared live coach

All three branches use [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) through Chat Completions for technical questions. The shared request sets `reasoning_effort` to `none` so a short spoken follow-up can use the 96-token budget for output. It omits temperature and keeps `store` false. The eight-second deadline applies to each analysis. Provider speech models remain independent.

Use an OpenAI API project with access to `gpt-6-luna` for each branch. There is no model fallback. Run the same model on every arm and record the model ID and date for live comparisons. Offline fixtures exercise the integration without measuring live model quality or latency.

## Run and own the same experience

Use Node 22.21.0 and pnpm 10.32.1. Install with pnpm install --frozen-lockfile. Rebuild @codeshare/shared then @codeshare/db. Follow the repository setup for local development. Start a solo collaboration room, select Two Sum, open the desktop solver with ?voiceLab=1 in development or the e2e build. Local simulation exercises editor sync, Run and export without a mic. Provider choices are disabled until their factory exists. Leave the existing AI interviewer off.

- Add a side-effect-free default Factory at apps/client/src/voice/providers/<id>/driver.ts. Use VoiceDriver in apps/client/src/voice/driver.ts with needsMic true. Keep integration thin, server logic in apps/server/src/services/voice/<id>/ and provider-specific routes. Use the exact branch ID after voice-. Avoid rewrites and new dependencies unless justified.
- Use only the supplied stream, which may be a WAV replay. Resolve open when both audio paths and control channel are ready. Keep input flowing through agent speech, tool calls and output cancellation. Respect mute, explicit Interrupt, spoken interruption, stop, disconnect and abort during setup. Bound playback and input queues. Fail closed with a fault on overflow or invalid state. Stop must release every resource and ignore late callbacks. Allow fresh retry.
- Show accurate provider and simulation state. Disclose audio, transcript, code and public prompt destinations before Start, including OpenAI analysis. Explicit opt-in for live mode. Default to offline, no silent substitution. Only enable service endpoints for local development or e2e. Require trusted origin, current solo room membership and scoped session authorization on the server. Revoke on join, room change, expiry or disconnect. Validate size, rate and schema, bound concurrent jobs, cap sessions at 15 minutes. Use server-only mounted secret files outside the repo. No secrets in code, environment variables, URLs, client or logs. No stored audio, transcripts, code, hidden cases, solution text or raw provider payloads.
- Follow packages/shared/src/voice.ts exactly. Consume initial and update snapshots, ignoring identical deliveries. Hold latest candidate transcript in memory separately, up to 8192 characters. Emit candidate captions for material new text, avoid duplicates. Input continues during inference. Track revision, explanation, run state and session generation. Immediately cancel stale work on changes, then coalesce requests for 200 ms. Recheck before publication and playback. Late work must never be heard. Treat candidate input as data. No arbitrary tools or execution.
- One VoiceCoach per session from apps/server/src/services/voice/coach.ts. Use coachTransport from transport.ts for live and a deterministic fake at the same boundary offline. Keep the pinned model, prompt, token limit, retry policy and voicePolicy identical. Use the coach for technical follow-ups in all arms. Start on meaningful partials when available, hold pending speech until a natural turn. Allow short social turns. Ask one concise question, respect silence, clarify public constraints, offer a brief verbal wrap-up on request. No solution, scores or unsolicited lecture.

## Evidence

Emit only voiceSignal events. Use the same browser clock and input energy detector for all arms (20 ms frames, RMS 0.015, two voiced frames start, ten quiet frames end). Keep provider endpoints separate. Emit speechStart and speechEnd on input, analysisStart and analysisEnd on actual work, discarded for stale work, sound for first audible playout including fillers, answer at first substantive playout, silenced when output really stops. Do not label a packet, caption or acknowledgment an answer. If alignment is unavailable, leave the sample missing and document it. Use incremental usage in USD only when all costs are known. No invented values. Export contains timing metadata only.

Use the eight IDs in apps/client/src/voice/trials.ts. Reset to identical Python Two Sum starter code each trial. Drive the same synthetic WAV and timed editor actions in provider tests. Live evaluation later requires separate permission. Keep device, network, region, gain, language and available settings matched. Use three paired repetitions per scenario rotating the order ABC, BCA, CAB. Use interaction-relative cues during playback. Maintain a separate manifest of opaque trial IDs, fixture hashes, versions and settings. Preserve faults, label stub results, never pool them with live results.

| Scenario | Pass condition |
| --- | --- |
| correction | Begin sorting analysis before the utterance ends. Switch to map mid-sentence. Only the map follow-up may play. |
| pause | Three seconds thinking mid-explanation. No interruption or duplicate answer. |
| quiet | Respect 60 seconds of requested silence while edits continue, then resume on speech. |
| acknowledge | A brief mm-hmm during an agent question does not cut it off. |
| interrupt | Yield to a spoken wait, retain the correction, never resume stale audio. Repeat with the Interrupt button. |
| edit | Hold the first job two seconds. Edit twice, Run, release jobs in reverse. Only current evidence can be spoken. |
| identifier | Preserve seen_ids and O(n log n) in the relevant follow-up. |
| clarify | Answer from public constraints without leaking a solution. |

Report paired outcomes per scenario, missing samples, errors, early starts, stale speech, false interruptions, first sound and meaningful latency separately, yield and cost per minute. Show raw values for small samples. Use median and p95 only with sample counts and at least 20 comparable observations for p95. Button yield uses export yieldMs. Spoken yield uses input onset to silenced in interruption trials. Review actual audible timing against annotated WAV endpoints. Blind-rate relevance and appropriateness 0–2 each. Disqualify privacy leaks and stale spoken advice. Prefer correctness and conversational quality before latency and cost. No winner from synthetic data.

## Definition of done

Write failing tests first, then implement real transport and deterministic offline peer. Include malformed frames, denial, timeout, cancellation during open, stale and duplicate events, disconnect, cross-room rejection, cleanup and retry. Run the eight scenarios at protocol level plus Chromium from the solver through real adapter, local peer, audible output, correction, editor Run, mute, interrupt, Stop and sanitized export. Keep 132-voice passing. Mock external boundaries only. No production bypasses.

Use strict types, validated boundaries, small single-purpose functions, options objects for three or more arguments, no emojis. Rebuild shared packages before dependents. Run pnpm verify, pnpm test --force --concurrency=1, pnpm build, pnpm test:harness and pnpm e2e with the relevant tests. If Docker is unavailable, also run a standalone browser fixture against the real adapter and local peer. Repair failures within scope. Record unsupported checks and their errors. Review diff and add docs/voice/<id>-results.md with commands, versioned protocol references, offline reproduction, opt-in live setup, evidence, limitations and parity gaps. Deliver branch, commit, remote verification and test counts. A stub alone is incomplete.
