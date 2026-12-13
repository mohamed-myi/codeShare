# Final report: ux-fixes

Job branch: `longrun/ux-fixes/main`. Date: 2026-12-12. All times are UTC.

## Result

- 33 pull requests merged into the job branch: 28 planned tasks, 2 follow-up tasks added during the run (t10b, t10c), and 3 cleanup groups. 0 tasks parked.
- Scope: findings F1 to F88, without F46 (legal text) and the "Visual" item, which the owner left out. F71 uses the text wordmark "CodeShare".
- Size against `main`: 230 product files changed, 27,415 lines added and 1,409 removed (tests included).
- Time: first worker started at 05:29, last merge at 12:27. That is 6 hours 57 minutes, and it includes the pause for the owner's go-ahead after the pilot.
- Comparison: the earlier codeShare session took about 18 hours for 23 pull requests.

## Checks

- Each task pull request passed "Task checks" (type-check, lint, unit and integration tests) before review.
- The full "Benchmark baseline" job (about 15 minutes, with the Playwright browser tests) ran on the job branch after merges: 15 passed, 6 failed, 30 were replaced by a newer run before they finished.
- All 6 failures were between 07:17 and 07:51. 5 had the same cause: the t10 pick notice took clicks over the Run button, so `e2e/tests/zz-rate-limits.spec.ts` timed out. Task t10c fixed it. 1 was a single failure of `scripts/e2e.test.mjs` ("runner cleans up after SIGINT") that didn't repeat.
- Every full run after 07:51 that finished passed, including the run on the t28 merge (48970138310), which holds all 30 tasks.
- The full run on the last product commit (794e988, the c3 cleanup merge, run 48974135818) passed: Benchmark baseline and Container Build. That commit holds all 33 pull requests. Only record files under `docs/longrun/` changed after it.

## Review rounds

45 reviews for 33 pull requests. 23 passed in round 1, 8 in round 2, 2 in round 3 (t08, t13).

| Task | Minutes, start to merge | Reviews | Blocking/minor per round |
|---|---|---|---|
| t01-dialog-base | 25 | 2 | 2/0, 0/2 |
| t02-notices | 23 | 1 | 0/3 |
| t03-forms | 17 | 1 | 0/2 |
| t04-routes-shell | 14 | 1 | 0/2 |
| t05-base-styles | 20 | 1 | 0/2 |
| t06-server-room-events | 38 | 2 | 1/1, 0/0 |
| t07-server-timer | 27 | 1 | 0/5 |
| t08-server-info | 61 | 3 | 2/3, 1/0, 0/0 |
| t09-cursors | 23 | 1 | 0/2 |
| t10-room-notices | 19 | 1 | 1/4 (merged on a draft review, see below) |
| t10b-hint-notice | 15 | 1 | 0/0 |
| t10c-e2e-run-result | 18 | 1 | 0/1 |
| t11-invite-share | 21 | 1 | 0/3 |
| t12-room-nav | 24 | 1 | 0/4 |
| t13-timer | 90 | 3 | 2/3, 1/5, 0/1 (includes a 46 minute stall) |
| t14-interview-confirm | 22 | 1 | 0/4 |
| t15-scorecard | 33 | 2 | 1/2, 0/3 |
| t16-interview-chat | 26 | 1 | 0/0 |
| t17-runner-errors | 17 | 1 | 0/4 |
| t18-join-info | 25 | 2 | 1/1, 0/1 |
| t19-problem-list | 27 | 2 | 1/0, 0/0 |
| t20-problem-filters | 26 | 2 | 1/2, 0/0 |
| t21-import-flag | 19 | 1 | 0/2 |
| t22-home-copy | 13 | 1 | 0/2 |
| t23-help-shortcuts | 27 | 1 | 0/5 |
| t24-solver-controls | 23 | 1 | 0/2 |
| t25-solver-phone | 38 | 2 | 1/5, 0/5 |
| t26-status-legal | 24 | 2 | 2/0, 0/0 |
| t27-titles-labels | 22 | 1 | 0/3 |
| t28-browser-tests | 22 | 1 | 0/1 |
| c1-cleanup | 36 | 1 | 0/1 |
| c2-cleanup | 34 | 1 | 0/2 |
| c3-cleanup | 36 | 1 | 0/2 |

Median time from start to merge is 24 minutes.

## Minor findings

The reviews logged 88 minor findings. A triage checked each one against the code at the end (`cleanup/triage.md`):

- 58 still applied. The 3 cleanup groups fixed all 58 (#69, #70, #71).
- 11 were already fixed by later tasks, and 10 were duplicates.
- 4 were not worth changing. The reasons are in `cleanup/triage.md`.
- 5 need a decision from the owner (next section).

6 minor findings came in after the triage and are still open. They are at the end of `minor-findings.md`:

1. t28: the dialog keyboard test doesn't open the Scorecard dialog.
2. c2: the guard test for focus outlines misses some Tailwind variant forms.
3. c2: dismissing the room error notice also removes the error from the Results panel.
4. c1: the End interview confirm stays open if the AI interviewer is turned off while it shows.
5. c3: when the rate-limit store fails on End in a room with no AI session, the error text names the AI interviewer.
6. c3: inline code spans now drop 1 space on each side, which no entry asked for.

## Decisions for the owner

Details, options and a recommendation for each are in `cleanup/decisions.md`. Nothing was changed for these.

1. Where the notice area sits. It starts under the header, so in the Solver a notice covers the Run and Submit row. A notice without buttons lets clicks through, so a click on its text presses the button under it.
2. Whether the partner's cursor name label hides while they are idle. It covers the line above the cursor.
3. On a phone, a hint that arrives while the Code or Results tab is open isn't shown or announced.
4. The "AI interviewer" button in the phone's bottom bar. A worker added it, and the spec only lists Run and Submit there.
5. The rate limit for timer target changes (10 per hour, counted per IP address across rooms).

## Owner decisions, built after the first report

The owner picked options for the 5 decisions on 2026-12-12. They are recorded in `SPEC.md` under "Owner decisions after review".

| Decision | Choice | Result |
|---|---|---|
| D1 notice position | (a) bottom of the viewport | Built in #74 (AC-D1) |
| D2 cursor name label | (b) hide after 3 seconds idle | Built in #73 (AC-D2). Round 1 was blocking: the editor library's inline style kept the label visible. Fixed in round 2. |
| D3 hint on a phone | (a) bring the Problem tab forward | Built in #74 (AC-D3) |
| D4 "AI interviewer" button in the phone bar | (a) keep | Spec only (AC-F5) |
| D5 timer target rate limit | (a) keep, marked temporary | Spec only |

This brings the job to 35 merged pull requests. The "Decisions for the owner" section above shows the state before these choices.

1 more minor finding is open from #74: a stored hint, which the server sends in 1 piece and not as a stream, doesn't bring the Problem tab forward at phone width.

The first 2 workers for these tasks did nothing, because the orchestrator had deleted the queue claim branches after the first report and the queue gave out 2 old entries. The claim branches were restored and the workers started again. The run skill now deletes claim branches only after the owner's merge.

## What the loop got wrong, and the fix

- **t10 merged on a draft review.** The reviewer wrote "pass", then changed its file to "blocking" 4 minutes later, after the merge. Fix: the reviewer writes its file once and then a `.done` marker, and the scripts wait for the marker. Task t10b fixed the blocking finding.
- **No full CI run finished for part of wave 2.** Each merge cancelled the running 15 minute job. Fix: on the job branch a running full job is no longer cancelled.
- **Reviewers rated likely browser-test breaks as minor.** The per-task checks don't run Playwright. Fix: a change that makes an existing test fail, Playwright included, is now blocking. That rule caught a stale spec in t08 before merge.
- **t13's worker stalled for 46 minutes and lost its work.** The cloud permission check refused `git add`, because the project's CLAUDE.md says to commit only on the owner's request. Fix: the worker prompt now states the owner's approval for commits on its own task branch, and the stall limit is 25 minutes.
- **False alarm from the lock check on t08**, after the worker merged the job branch into its branch. Fixed in the check.
- **The fix-round rule in the script was stricter than the plan** (it would have parked t08 at round 2 though its blocking count fell). Fixed to allow 2 fix rounds.
- **t16 changed after its review**, because its worker merged the job branch and resolved a conflict by hand. A separate review of only that resolution passed before the merge.

## Not done in this job

- The pull request from `longrun/ux-fixes/main` into `main` is opened for the owner to merge. Nothing was pushed to `main`.
- Deploy runs after the owner's merge.
