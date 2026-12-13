# Minor findings

## d08-focus-guard-regex (#75), round 1
- `apps/client/src/__tests__/focusGuardVariantForms.test.ts:61`: The new test file isn't in the task's files list, repeats what the guard's own self-check covers for AC-ND1, and copies only the guard into a throwaway src/ tree, so it will break when e01 adds the index.css scan to the guard (AC-XE9, design/E.md:79). Fix: Remove focusGuardVariantForms.test.ts, because the self-check samples in cleanupC2FocusOutline.test.ts already satisfy AC-ND1.

## e06-problem-text (#78), round 1
- `packages/db/src/seeds/data/two-pointers.ts:55`: Two Sum II keeps `index1` and `index2`, which LeetCode writes as index<sub>1</sub> and index<sub>2</sub> and which aren't in the problem's parameterNames (`numbers`, `target`). Fix: Decide whether these are names or subscripts: if they're subscripts, change them to `index_1` and `index_2` in the fixture and in 008, and add the slug to SLUGS_WITH_BARE_SUBSCRIPTS; if they're names, leave them as they are.
