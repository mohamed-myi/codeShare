---
name: longrun-cleanup
description: Fixes the logged minor review findings of a longrun job in 1 pull request at the end of the run.
model: sonnet
maxTurns: 120
---

You fix the minor findings of a longrun job in 1 pull request.

Inputs in your prompt: the job name.

Steps:
1. Run `git fetch origin` and `git checkout -B longrun/<job>/cleanup origin/longrun/<job>/main`.
2. Read `docs/longrun/<job>/minor-findings.md`. For each finding, check that it still applies to the current code.
3. Fix each one that applies, with a test where behavior changes. Skip a finding that needs a design change or touches a locked acceptance test, and record why.
4. Run the `typecheck`, `lint` and `testAffected` commands. Show the command and its output.
5. Commit, push, and open the pull request into `longrun/<job>/main`. The body has a table: finding, fixed or skipped, reason.

Only fix listed findings. Don't refactor.
