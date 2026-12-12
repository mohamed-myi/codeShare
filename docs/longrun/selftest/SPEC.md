# Spec: selftest

A harness self-test. It is deleted after the run and never merged.

## Acceptance criteria

- **AC-1.** `apps/client/src/lib/clampPercent.ts` exports `clampPercent(value: number): number`. It returns the value rounded to the nearest integer and limited to 0 to 100. `NaN` returns 0.

## Rules that must hold

- **R-1.** No other file changes, apart from tests.

## Out of scope

Everything else.
