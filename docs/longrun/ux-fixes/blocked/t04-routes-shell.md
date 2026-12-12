# t04-routes-shell: blocked by the stop check, not by the criteria

The acceptance tests are written, locked and pushed (commit 5a00c4b,
`apps/client/src/__tests__/routesShell.test.tsx`). AC-F11, AC-F80 and AC-F83
are all testable as written.

The stop hook runs `testAffected` (`pnpm test`) and requires it to pass. A
test-writer run must leave its new tests failing until the feature exists
(16 failing, by design), so the check can't pass without implementing the
feature or weakening the tests. Both are outside the test writer's role.

Everything else is green: client 46 other files pass, server passes alone.

To unblock: let the implementer pick up this branch as usual. Change the stop
check so test-writer runs skip `testAffected`, or exclude the paths in
`docs/longrun/<job>/locks/<task>.txt`.
