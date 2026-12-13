# Minor findings

## d08-focus-guard-regex (#75), round 1
- `apps/client/src/__tests__/focusGuardVariantForms.test.ts:61`: The new test file isn't in the task's files list, repeats what the guard's own self-check covers for AC-ND1, and copies only the guard into a throwaway src/ tree, so it will break when e01 adds the index.css scan to the guard (AC-XE9, design/E.md:79). Fix: Remove focusGuardVariantForms.test.ts, because the self-check samples in cleanupC2FocusOutline.test.ts already satisfy AC-ND1.
