# Parked tasks

## c02-runner-errors-breakers (pull request #77)

Parked on 2026-12-13, round 1. The implementation is done and the task checks pass.

Reason: the GitGuardian secret scan fails on the pull request. The locked test file
`apps/server/src/__tests__/integration/runnerProviderErrors.test.ts` line 23 holds a made-up test value
with an `sk-live-` prefix, which the scan reads as a live key. The value never reaches a real service.
The file is on the task's lock list, so the worker may not edit it.

Decision needed from the owner, 1 of:
- Allow 1 change to the locked file that makes the value plainly fake, for example `test-judge0-key`.
- Mark the incident as a test credential or false positive in GitGuardian.
- Accept the failed scan and let the review and merge go on as it is.

Waiting on it: c03-run-limits-refusals, c04-runner-state-status.

Resolved on 2026-12-13: the owner allowed the edit. The value is now `test-judge0-key`, changed in 1 commit that the orchestrator made and recorded as the new lock baseline. The task is back in the run.

Still parked on 2026-12-13: the secret scan checks every commit of the pull request, and the old test commit still holds the old value, so the scan stays failed. The final files are clean. Open: rewrite the task branch's history with a force push, or mark the incident in GitGuardian, or accept the failed scan.

Resolved on 2026-12-13: the owner approved the force push. The task branch is rewritten: the value is replaced in the test commit itself, the 3 implementation commits are replayed unchanged, and the blocked note is dropped. The final files are the same as before the rewrite. The task is back in the run.

## b02-mono-font (no pull request yet)

Parked on 2026-12-13, round 1. The implementation is done on the task branch (commit 966ed9d). Type-check, lint and unit tests pass, and 7 of the 8 browser tests in the locked spec pass.

Reason: the locked browser test `e2e/tests/80-css-foundations.spec.ts` (test "font-mono text on the Status page uses the app's monospace stack", line 223) expects the first `dt` in "Dependency circuits" to be visible. That list is inside the "Server details" section of `apps/client/src/pages/StatusPage.tsx` (line 187), which is closed when the page loads, so the check times out. The spec doesn't ask for the section to be open by default (AC-L20 and AC-M2b treat it as a toggle). The file is on the task's lock list, so the worker may not edit it. The orchestrator confirmed both the test lines and the closed section on the task branch.

Decision needed from the owner, 1 of:
- Allow 1 change to the locked test: click "Server details" before the circuit check. The orchestrator makes it in 1 commit and records it as the new lock baseline, as was done for c02. No force push is needed.
- Change the Status page to open "Server details" by default. This is outside the spec.

Waiting on it: every pending task (35), directly or through another task.

Resolved on 2026-12-13: the owner allowed the edit. The test now clicks "Server details" before the circuit check, changed in 1 commit that the orchestrator made (c677bac) and recorded as the new lock baseline. The blocked note is dropped. The task is back in the run.

## d03-hint-history (pull request #98)

Parked on 2026-12-13, round 1. The implementation is pushed, and `Task checks` passes on the pull request.

Reason: the locked browser test `e2e/tests/52-hint-history.spec.ts` asks for a second hint (line 204) as soon as the Request Hint button is enabled. The browser tests set `ROOM_HINT_COOLDOWN_MS` to 1000, and the cooldown runs from the previous request, so on a fast machine the server rejects the second request with `cooldown_active` and the consent card never shows. The test's comment says "after the cooldown", but nothing in it waits. The worker reproduced it locally. No spec criterion asks the client to disable the button during the cooldown. The file is on the task's lock list, so the worker may not edit it.

Decision needed from the owner, 1 of:
- Allow 1 change to the locked test: wait past the cooldown before the second request. The orchestrator makes it in 1 commit and records it as the new lock baseline, as was done for b02. No force push is needed.
- Add a criterion that Request Hint stays disabled during the requester's cooldown. This is new scope outside d03.

Waiting on it: every pending task (28), directly or through another task.

Resolved on 2026-12-13: the owner allowed the edit. The test now waits 1.1 seconds before the second request, changed in 1 commit that the orchestrator made (46b8d93) and recorded as the new lock baseline. The blocked note is dropped. The task is back in the run.
