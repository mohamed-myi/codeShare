# t03-forms: blocked by the stop check, not by the criteria

The acceptance tests for t03-forms are written, locked and pushed in commit 3d80f11:

- apps/client/src/__tests__/homePageForms.test.tsx (21 tests)
- apps/client/src/__tests__/joinPageForms.test.tsx (6 tests)

Every criterion (AC-F14, AC-F15, AC-F16, AC-F72, AC-F87) can be tested as written. As the test writer requires, 26 of the tests fail because the feature is missing. The only other failure is the turbo server task, which was stopped after the client task failed. Run on their own, the server tests pass (1663 passed, 241 skipped), and the other 436 client tests pass.

The longrun stop hook runs `testAffected` (`pnpm test`) and won't let the session finish while any test fails. The test writer must leave the new tests failing and must not implement the feature, so the session can't satisfy both. The hook says to follow the blocked steps in that case.

Needed to unblock: let the stop hook skip the paths in `docs/longrun/<job>/locks/<task>.txt` during the test-writer step, or accept failures in those paths only. Then send t03-forms on to the implementer. The tests need no changes.
