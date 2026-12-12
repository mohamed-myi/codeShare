# t01-dialog-base: blocked on the stop check, not on the tests

The acceptance tests are written, locked and pushed (commit 19dc596,
`apps/client/src/__tests__/sharedDialog.test.tsx`). 25 of 30 fail because the shared
`components/Dialog.tsx` and its use in Import, Confirm, Room code and Scorecard don't
exist yet. This is the state the test-writer step is supposed to leave.

The longrun stop hook runs `testAffected` (`pnpm test`) and refuses to finish while any test
fails. The only failures are these 25 new acceptance tests: the other 440 client tests pass,
and the server suite passes when run by itself (1663 passed, 241 skipped). Its
ELIFECYCLE line comes from turbo stopping after the client failed.

A test-writer can't make the check pass without implementing the feature, which its
instructions forbid. Nothing in the criteria is untestable.

Needed: run the implementer for t01-dialog-base on this branch as usual, and change the
stop check so the test-writer role skips `testAffected` or leaves out the files in
`docs/longrun/<job>/locks/<task>.txt`.
