# Design and test notes: Code runner, run limits, Status and fonts

Part of the spec for `live-test-fixes`. Read it with `SPEC.md` before a task whose id starts with `c`.

## Design

Extra defects that don't have their own criterion: XC1 is covered by AC-M1b (the rest is out of scope above), XC2 by AC-L43b, XC6 (Judge0 error bodies never read) by AC-H1a, XC9 (per-instance "Executions today") by AC-M2e, and XC7 (wrong half open test data) by the test notes for AC-M2b.

### Fonts and Privacy (AC-L1a, AC-L1b, AC-XC10, AC-XC11)

- Cause: `apps/client/index.html:8-13` loads Google Fonts, and `apps/server/src/plugins/securityHeaders.ts:32-34` allows only `'self'` for styles and fonts. Only the Fastify server sends the policy. Local dev and the e2e suite use the Vite dev server, so no test saw it.
- Add 4 files under `apps/client/src/assets/fonts/`: `space-grotesk-latin-400-normal.woff2`, `space-grotesk-latin-500-normal.woff2`, `jetbrains-mono-latin-400-normal.woff2`, `jetbrains-mono-latin-500-normal.woff2`. Take them from the `@fontsource/space-grotesk` and `@fontsource/jetbrains-mono` packages (for example with `npm pack`, then copy the files) or from the upstream releases. Add no dependency. Vite gives each file a name with a content hash under `/assets/` in the build, so a changed file gets a new address. The server sends every static file except `index.html` with `public, max-age=31536000, immutable` (`staticAssets.ts:106`), so a fixed name under `public/` would never be fetched again after a change.
- Both fonts use the SIL Open Font License 1.1. Add `OFL-space-grotesk.txt` and `OFL-jetbrains-mono.txt` under `apps/client/public/fonts/`, so the license texts ship with the site.
- `apps/client/src/index.css`: 4 `@font-face` rules with family names "Space Grotesk" and "JetBrains Mono" (the names the font tokens and `CodeEditor.tsx:227` already use), weights 400 and 500, `font-display: swap`, `src: url("./assets/fonts/<file>") format("woff2")` (a path relative to `index.css`, so Vite bundles it). Don't change the tokens or the mono classes (area B).
- `apps/client/index.html`: remove the 2 `preconnect` links and the stylesheet link. No policy change: `font-src 'self'` allows the files, and `staticAssets.ts` already serves `.woff2` and `.txt`. In the Vite dev server (local and e2e) the fonts load from `/src/assets/fonts/`, also the page's own origin.
- `apps/client/src/pages/PrivacyPage.tsx`: the text in AC-L1b and AC-XC10. The retention sentences hold both before and after area A's H2 change (Leave frees the seat and the empty room stays until the 30-minute idle cleanup). The Redis key of an empty room expires 61 minutes after its last write, also when no instance runs the idle sweep. Set `LEGAL_LAST_UPDATED` in `apps/client/src/lib/siteConfig.ts` to the day of the change.
- `securityHeaders.ts`: export `buildContentSecurityPolicy` so the guard test can read the policy.

### Runner errors and breakers (AC-H1a, AC-XC3, AC-XC4)

- `apps/server/src/clients/Judge0Client.ts:88-95`: on a status that isn't 2xx, read the body as text, cut it to 200 characters, remove line breaks, and replace any copy of `JUDGE0_API_KEY` with `[redacted]`. A failed body read leaves the message out. Set `errorType` to `auth_rejected` for 401 and 403, `rate_limited` for 429, and `http_error` for the rest. Put the text in a new optional `providerMessage` field on `DependencyError` (`apps/server/src/lib/dependencyError.ts`). `dependencyErrorLogFields` adds `provider_message`. `failureOutcome` in `executionHandler.ts` already logs these fields, so it needs no change. The text never goes into an event or an HTTP response.
- Keep the body reader in the Judge0 client, so the key check in the next group can use it.
- `apps/server/src/lib/circuitBreaker.ts:63-81`: add a trial flag. In `half_open`, the first call sets it and runs. Calls made while it's set throw the `circuit_open` `DependencyError` without running. The flag clears when the trial ends and on `reset()`.
- Add `wouldReject(): boolean` to the `CircuitBreaker` interface: true when the state is `open`, or `half_open` with the trial flag set. The Judge0 client exposes it as `wouldReject()`, next to `getCircuitState()` (`Judge0Client.ts:126-128`). c03 uses it for AC-M1b.
- New `apps/server/src/lib/circuitStateLog.ts`: builds an `onStateChange` handler from a logger and a dependency name. It logs `circuit_state_changed` and calls `recordCircuitState` (`apps/server/src/lib/metrics/appMetrics.ts:72-81`, no caller today). `createJudge0Client` and `createGroqClient` get an options argument with `onCircuitStateChange`, as `createOpenAIClient` already has. `apps/server/src/server.ts:115-117` passes the handler to all 3 clients.

### Run limits and refusals (AC-M1a, AC-M1b, AC-L43a, AC-L43b)

- Cause of M1: `executionHandler.ts:715-719` keeps the room's run whenever `submissionReserved` is true, and that flag is set before the Judge0 call (`executionHandler.ts:555`). So every runner failure after the reserve counts.
- `handleExecution` passes `submissionReserved && outcome is not runner_unavailable` to `finishClaim`. Use the final outcome (after `runWhileRenewing`). `Room.finishExecution` and its refund stay as they are. The site's daily run isn't given back.
- `runAtJudge0Slot`: after the claim renewal and before `reserveSubmission`, end the run with the runner error when `deps.judge0Client.wouldReject?.() === true`. Log `execution_rejected` with `reason: "circuit_open"` at warning level. Add an optional `wouldReject(): boolean` to `ExecutionHandlerDeps.judge0Client` and to the `Judge0Client` interface in `apps/server/src/ws/socketio.ts:48`. It's optional so the existing test doubles keep working. c02 adds it to the real client, so c03 runs after c02. A check of `getCircuitState() === "open"` would let runs pass while a half open trial runs; they would use a daily run and then be refused by the breaker without reaching Judge0, against M1-b.
- Cause of L43: `Room.canExecute()` returns a fixed text (`Room.ts:363-365`). In the race, `takeClaim` sends the claim refusal without `isRunStillActive` and with the refused update's `stateVersion` (`executionHandler.ts:260-268`). The client then unlocks, and it records the run fields at that newer version, so it can drop the starter's later `execution:started`.
- `Room.canExecute()` builds the AC-L43a text from `executionStartedBy` and marks the result as "run active". `claimExecution` (`executionClaims.ts:63-69`) passes that mark on. For a "run active" refusal, `takeClaim` sends `execution:error` to the requester only, with `errorType: room_limit`, the new text, `isRunStillActive: true`, and no `stateVersion`, because the refusal changes no run state. Other claim refusals keep their version. `execution:error` isn't in `VERSIONED_EVENTS` (`apps/server/src/lib/stateVersion.ts:56-69`), so `stateVersionEmits.test.ts` allows this send. Add this exception to the architecture paragraph about versions. The client needs no change: an unversioned error isn't recorded in the order, and the reducer keeps the lock when `isRunStillActive` is true and a run is in progress (`roomReducer.ts:266-282`).
- The middleware path (`authMiddleware.ts:281-289`) already sends `canExecute().reason`, so it gets the new text with no change there.
- `docs/architecture.md`, "Running code": add that runner failures don't count toward the room's runs, that a breaker that would refuse the call skips the daily run, and that a refused second run names the starter. In "Protection and limits", the room limits row ("20 executions") says that runner failures don't count.

### Shared runner state, `/api/status` and readiness (AC-H1b, AC-M2c, AC-M2d, AC-M2e, AC-XC8)

- Cause of M2: the breaker lives in each instance's memory (`Judge0Client.ts:38-42`) and opens only after 5 failures in a row. `/api/status` reads the breaker of the instance that answers (`apps/server/src/index.ts:172-187`). Half open counts as available (`index.ts:176`, `routes/status.ts:89-95`). "Executions today" reads a per-instance counter of successful results (`routes/status.ts:48`).
- Runner access state. Add to the `ReliabilityStore` interface (`apps/server/src/lib/reliabilityStore.ts:44-52`):
  - type `RunnerAccess = { status: "accepting" | "rejected"; changedAt: string }` (ISO time);
  - `recordRunnerAccess(status: "accepting" | "rejected", now?: number): Promise<void>`;
  - `getRunnerAccess(): Promise<RunnerAccess | null>`.
- `MemoryReliabilityStore` keeps it in a field. Memory mode has 1 instance by design, and `globalCounters` uses a memory store until `configure()`. `RedisReliabilityStore` keeps 1 JSON string at `{prefix}runner:access` with no TTL. It reads and writes through `send()`, so every command has the deadline, and it validates the read with Zod. A missing or invalid value reads as `null`. `clear()` also deletes this key.
- New `apps/server/src/lib/runnerAccess.ts`:
  - a recorder `{ record(status) }` built from the store and a logger. It doesn't wait for the write. A failed write logs `runner_access_write_failed` at warning level and never changes a run's outcome.
  - `runJudge0KeyCheck(client, logger, environment)`, which runs the AC-H1b check and logs `judge0_key_check`. It returns at once when `environment` is `"development"`: `pnpm dev` restarts the server on every save (`tsx watch`), and `.env.example` points at RapidAPI. It catches every error and never rejects, because `index.ts` calls it with `void` and an unhandled rejection stops Node.
- `Judge0Client.ts`: the options argument gets `runnerAccess`. Every 2xx answer records `accepting`, and every 401 or 403 records `rejected`. Other failures record nothing. Add `checkAccess()`: `GET {JUDGE0_API_URL}/about` with `buildHeaders`, outside the breaker, with `JUDGE0_REQUEST_TIMEOUT_MS`. It records the same way and returns `{ result: "ok" | "rejected" | "failed", statusCode?, providerMessage? }`.
- `apps/server/src/server.ts`: `ServerRuntimeDeps` gets `runnerAccess`, and the Judge0 client gets it.
- `index.ts`:
  - builds the recorder from `reliabilityStore`;
  - starts `void runJudge0KeyCheck(client, logger, config.NODE_ENV)` once after `setupUpgradeRouting` returns. The e2e suite and `pnpm test:multi-instance` use `NODE_ENV=test`, so they still run the check against the stub. Only `index.ts` calls it, so integration tests send no real request;
  - makes `collectDependencyStates` async. For `judge0`, it sets `available` to `state !== "open" && access?.status !== "rejected"` and keeps `circuitState` as the breaker's own state. A failed read logs `status_runner_access_failed` and uses `null`;
  - passes `getRunsToday: () => reliabilityStore.getUsageSnapshot().then((usage) => usage.judge0)`.
- `apps/server/src/routes/status.ts`: `StatusRouteDeps.getDependencyStates` may return the list or a `Promise` of it, and the route awaits it. A new optional `getRunsToday` returns `Promise<number>`; without it, `executionsToday` is 0. Then the 3 other tests that register `statusRoutes` with a plain list (`metricsRoute.test.ts`, `accessRoutes.test.ts`, `rateLimitStoreFailure.test.ts`) still compile. `status` follows AC-M2c. `current.executionsToday` comes from `getRunsToday`. On a rejection, the value is 0 and the route logs `status_runs_today_failed`.
- Don't widen the `circuitState` enum and don't add a reason field. An older page parses `/api/status` with `statusResponseSchema`, and the reason stays in logs (R-6). The shape of `StatusResponse` doesn't change. Update the doc comment of `StatusSnapshot.executionsToday` in `packages/shared/src/types.ts`.
- `apps/server/src/routes/health.ts:93-98, 137-143`: `buildHealthResponse` takes an option to count the runner. `/api/health` counts it, as now. `/api/ready` doesn't, so an open Judge0 breaker changes neither its status code nor its body's `status`. Cloud Run uses `/api/ready` as the startup probe, so today a runner outage blocks new instances.
- `e2e/support/stub-server.mjs`: add `GET .../judge0/about`, which answers 200 with a small JSON body and adds an entry to a new `judge0About` list in the journal (not the `judge0` list, which e2e tests count). The e2e suite and `pnpm test:multi-instance` use this stub. Before this change the stub answers 404 to unknown paths (`stub-server.mjs:429`), which gives `result: "failed"` and records nothing. The load tests' own stub gets the same 404, which is harmless.
- `scripts/multi-instance.mjs` passes the stub's URL to the scenario. `scripts/lib/multi-instance-scenario.mjs` polls the stub's `/__journal` after p1 and p2 start, with a deadline, until it has 2 `judge0About` entries (1 per server start), because the check runs after startup with no wait. It then confirms there are no more before the scenario starts another server. Nothing in `scripts/lib/` resets the journal. The e2e suite can't check this, because each test resets the journal (`e2e/support/app.ts:22`).
- CI: the container smoke step in `.github/workflows/ci.yml` points `JUDGE0_API_URL` at the real RapidAPI host with a placeholder key and `NODE_ENV=production`, so the key check would call RapidAPI on every run of that job. The orchestrator points it at a local address before the first task starts. No task edits `.github/workflows/` (locked, R-25).
- `docs/architecture.md`: in "Metrics and status", say that the code runner's state and "Runs today" are shared through the state store, and that `/api/ready` doesn't depend on Judge0. Add `runner:access` to "What lives in Redis".
- Cost: 1 provider request for each instance start, and none in development.

### Status page (AC-M2a, AC-M2b, AC-M2f)

- Cause: the headline reads only `data.status` (`apps/client/src/pages/StatusPage.tsx:99-110`), and the badge maps the circuit state alone (`apps/client/src/components/status/DependencyBadge.tsx:5-26`).
- `DependencyBadge.tsx`: export 1 function that gives a badge state for a dependency: `outage` when `available` is false, `recovering` for half open, `operational` for closed, and `not_configured`. The badge and the headline both use it.
- `StatusPage.tsx`: compute the headline from `withKnownServices(data.dependencies)` and that function. Rename the tile label to "Runs today", and the run texts of AC-M2f (`StatusPage.tsx:123-166`). The latency chart and the per-minute chart read completed runs (`executionsCompleted`), and the tile reads daily runs used, so the names say which is which. The page works with the current server too, because an open breaker already sends `available: false`. This task needs no server task first.

### Hint status line (AC-L39a, AC-L39b)

- Cause: `ProblemHintStatus` returns a fragment (`apps/client/src/components/ProblemHintStatus.tsx:50-135`), so each block is a separate child of the panel's `space-y-8` stack (`ProblemPanel.tsx:26`). During a run, lines 129-133 add a paragraph above the description. That's 1 line plus a 32 px gap, about 52 px.
- In Collaboration mode, wrap the hint row and 1 always-rendered status line (test id `hint-status-line`) in 1 container. The panel stack then gets no extra child and no extra gap. The line keeps the height of 1 line of `text-sm` when empty. Its text follows the existing conditions, which can't hold at the same time: waiting (own request pending), "All hints used", or the execution message. The consent card for the partner and the hint text blocks stay as they are.
- Area D edits the same file (M3 every hint, L37 countdown and live region, L38, L52). L37's countdown and live region go inside this line. Don't edit `ProblemPanel.tsx`; area E edits it for L46.

## Test notes

- **Fonts and Privacy:**
  - `apps/client/src/__tests__/legalPages.test.tsx:109-113` asserts the Google Fonts line. Change it to assert the line is gone and the Redis Cloud text is there (R-12).
  - Unit test (style of `themeContrast.test.ts`): `index.css` has the 4 `@font-face` rules with family, weight and `font-display: swap`, each font file exists in `apps/client/src/assets/fonts/`, and both OFL texts exist in `apps/client/public/fonts/`.
  - Guard test (AC-XC11): a server test that reads the 2 client files and checks each outside URL against `buildContentSecurityPolicy`. It skips the content of `data:` URLs; `index.css:75` holds `http://www.w3.org/2000/svg` inside one.
  - Playwright (AC-L1a): `document.fonts.load` for each of the 4 faces, plus the network log has 4 `.woff2` requests to the page's own origin and none to a Google origin. The e2e suite uses the Vite dev server, so check the origin, not the `/assets/` path.
- **Runner errors and breakers:**
  - `apps/server/src/clients/__tests__/Judge0Client.test.ts:75` expects `http_error` for 429. Change it to `rate_limited` (R-12).
  - New Judge0 client tests: 401, 403, 429 and 500 each give the error type and `provider_message`; a body over 200 characters is cut; a key in the body is redacted.
  - `circuitBreaker.test.ts`: add the single trial and the concurrent refusal, and `wouldReject()` for closed (false), open (true), half open with no trial (false) and half open with a trial running (true). The existing half open cases still hold.
  - Unit test for `circuitStateLog.ts`, and a `/metrics` check that `circuit_breaker_trips_total` goes up.
  - `executionHandler.test.ts:539` (metadata logged once) only gains the new field.
- **Run limits and refusals:**
  - `storeConcurrency.test.ts:100-118` uses an exact `toEqual` with `stateVersion: expect.any(Number)` and the old text. Change it to the new text, `isRunStillActive: true` and no `stateVersion` (R-12).
  - `executionClaimLoss.test.ts:118`, `executionClaimRenewal.test.ts:139` and `handlerStoreFailure.test.ts:352` assert "Execution already in progress." with a seated starter. Change them to the AC-L43a text.
  - `RoomLocks.test.ts:65` and `authMiddleware.test.ts:202` keep the old text: no starter, or a mocked `canExecute`.
  - New `executionHandler.test.ts` cases:
    - each runner failure in AC-M1a leaves `submissionsUsed` unchanged;
    - `:834` (a compile error counts) and `:1082` (a stale run counts) stay as they are;
    - with `wouldReject` returning true, Judge0 isn't called and `globalCounters.getStore().getUsageSnapshot()` shows `judge0` unchanged;
    - a runner error whose end write fails in the room store leaves `submissionsUsed` counted (AC-M1a).
  - New client reducer and bindings test: a refusal with `isRunStillActive: true` and no version, then an `execution:started` with a lower version, leaves the lock and the starter's name in place. The other order (the refusal first, with no run in progress) shows the refusal text until `execution:started` locks and clears it.
- **Shared runner state, status and readiness:**
  - `healthRoute.test.ts` keeps "returns 'degraded' when Judge0 circuit OPEN" for `/api/health`. Add a `/api/ready` case: 200 with `judge0.circuitState: "open"`.
  - `statusRoute.test.ts:84` reads `executionsToday` from `executionsCompleted`. Change it to the `getRunsToday` source (R-12). `statusRouteHelper.ts:12` and the other plain-list doubles can stay as they are.
  - Add status route cases: half open gives `degraded`; a rejected runner access gives `judge0.available: false` with `circuitState: "closed"`; a failed read falls back.
  - `reliabilityStore.test.ts` (memory) and `reliabilityStore.redis.test.ts` (`describeWithRedis`): 2 store instances on 1 prefix; 1 records `rejected` and the other reads it; `accepting` clears it; `clear()` removes it.
  - A unit test for `runJudge0KeyCheck` with a mocked fetch: 403 logs `rejected` and records it; 404 logs `failed` and records nothing; a fetch that throws, a body read that throws and a recorder that rejects all resolve with no rejection; `"development"` sends no request.
  - `pnpm test:multi-instance`: after p1 and p2 start, poll the journal with a deadline until it has 2 `judge0About` entries, then confirm it has no more before the scenario starts another server.
- **Status page:**
  - `statusPage.test.tsx:83-101`: add half open giving "Partial degradation", `closed` with `available: false` giving "Outage", and "Not configured" leaving "All systems operational". Assert the "Runs today" label and the AC-M2f chart texts.
  - `statusLegalPolish.test.tsx:335` asserts "No executions recorded yet.". Change it to the AC-M2f text (R-12).
  - `statusServiceNames.test.tsx:51` and `:65` use `half_open` with `available: false`, which the server never sends (XC7). Set `available: true`, so `:65` still expects "Recovering" (R-12).
  - No e2e spec reads the headline or the tile label.
- **Hint status line:**
  - `hintExecutionMessage.test.tsx`, `problemPanel.test.tsx:229`, `runnerErrorState.test.tsx` and `roomPage.test.tsx` read the texts, which stay the same.
  - New component test: the element with test id `hint-status-line` is the same node before, during and after a run. Only its text changes.
  - Playwright (AC-L39b): at 1280 by 800, set the stub's `judge0.delayMs` through `/__scenario`. Compare the description's `boundingBox().y` before the run, while "is running" shows, and after the result.
