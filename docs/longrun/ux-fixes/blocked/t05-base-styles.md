# t05-base-styles: blocked by the stop check

The acceptance tests are written and locked (commit dea98f2,
`apps/client/src/__tests__/baseStyles.test.ts`). As the test-writer step
requires, 17 of them fail because the base styles in `index.css` don't exist
yet. A sample implementation of `index.css` passed all of them.

The longrun stop hook runs `testAffected` (`pnpm test`) at the end of the
test-writer run and refuses to finish while any test fails. The test writer
must not implement the feature, so this step can never pass that check.

The rest of the suite passes: client 440 passed (only baseStyles.test.ts
fails) and server 1663 passed, 241 skipped.

The criteria are all testable, so nothing is blocked in the spec. To unblock,
skip the testAffected stop check for test-writer runs, or leave out the paths
in `locks/<task>.txt`, then hand the task to the implementer.

Separate note for AC-F84: `AccessGate.tsx` and `HomePage.tsx` use
`min-h-[calc(100vh-4rem)]`. Changes to `index.css` can't reach these values,
so they need a task that is allowed to edit those pages.
