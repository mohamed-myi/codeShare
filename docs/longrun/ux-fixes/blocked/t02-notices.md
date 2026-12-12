# t02-notices: blocked by the stop gate, not by the spec

The acceptance tests for t02-notices are complete, locked and pushed (commits `fc0ef92`, `7e07504`):

- `apps/client/src/__tests__/noticeProvider.test.tsx` (8 tests)
- `apps/client/src/__tests__/roomSessionNotices.test.tsx` (4 tests)
- `apps/client/src/__tests__/editorResetNotice.test.tsx` (6 tests)
- `apps/client/src/__tests__/roomProviderNotify.test.tsx` (2 tests)

All 20 fail only because the feature is missing, as the test-writer instructions require. I checked
them against a throwaway stub of `NoticeProvider` (8 provider tests passed) and a temporary
`notify` wiring in `RoomProvider` (both wiring tests passed). Both were removed before committing.
`pnpm typecheck` and `pnpm lint` pass. The server suite passes on its own.

## Why this is parked

`.claude/hooks/longrun-stop-gate.sh` runs `testAffected` (`pnpm test`) on every task branch,
including the test writer's. A test writer's branch fails that check by design, so the only exit
the gate offers is `.longrun/blocked`. No criterion in AC-F56 is untestable.

## What unblocks it

Nothing in the spec needs to change. The orchestrator can hand this branch to the implementer
as is. To stop this recurring for later tasks, let the stop gate skip `testAffected` for the
test-writer step, or skip it when the only failures are in the task's own lock list.
