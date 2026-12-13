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
