#!/usr/bin/env bash
# Orchestrator check before merge: did the task branch change a locked file
# after the test writer's lock commit? Catches edits made through the shell.
# Policy and baseline come from the integration branch, never from the worker's edits.
# Usage: longrun-check-locks.sh <task-branch-ref> [lock-sha]   Exit 1 lists the files.
# lock-sha is the test writer's commit as the orchestrator recorded it.

set -uo pipefail
source "$(dirname "$0")/longrun-lib.sh"

ref="${1:?usage: longrun-check-locks.sh <task-branch-ref> [lock-sha]}"
recorded="${2:-}"
branch="${ref#origin/}"
lr_is_task_branch "$branch" || { echo "not a task branch: $branch" >&2; exit 2; }
cd "$(git rev-parse --show-toplevel)" || exit 2

integration="$(lr_integration_ref "$branch")" || { echo "no integration branch for $branch" >&2; exit 2; }
base="$(git merge-base "$integration" "$ref")" || { echo "no merge base for $ref" >&2; exit 2; }

lock="$(lr_lock_file "$branch")"
if [[ -n "$recorded" ]]; then
  # A recorded baseline must still be in the branch's history.
  lock_commit="$(git rev-parse --verify --quiet "$recorded^{commit}")" || { echo "unknown lock commit $recorded" >&2; exit 2; }
  git merge-base --is-ancestor "$lock_commit" "$ref" || { echo "lock commit $recorded is not in the history of $ref" >&2; exit 1; }
  git merge-base --is-ancestor "$base" "$lock_commit" || { echo "lock commit $recorded is older than the integration branch" >&2; exit 2; }
else
  # Fallback baseline: the first commit that added the lock list.
  lock_commit="$(git log --diff-filter=A --reverse --format=%H "$base..$ref" -- "$lock" | head -n 1)"
fi
if [[ -z "$lock_commit" ]] || ! git cat-file -e "$lock_commit:$lock" 2>/dev/null; then
  echo "no lock list at $lock on $ref" >&2
  exit 2
fi

global_patterns="$(git show "$integration:.claude/longrun.json" 2>/dev/null | jq -r '.lockedPaths[]? // empty')"
task_patterns="$(
  git show "$lock_commit:$lock" | grep -v '^[[:space:]]*\(#\|$\)'
  echo "$lock"
)"

violations=()
# check <patterns> <from>: add each changed path under a pattern.
check() {
  local path pattern
  while IFS= read -r path; do
    [[ -z "$path" ]] && continue
    while IFS= read -r pattern; do
      [[ -z "$pattern" ]] && continue
      if [[ "$pattern" == */ && "$path" == "$pattern"* ]] || [[ "$path" == "$pattern" ]]; then
        violations+=("$path")
        break
      fi
    done <<<"$1"
  done < <(git diff --no-renames --name-only "$2" "$ref")
}
# Project-wide locked paths: nothing on the branch may change them.
check "$global_patterns" "$base"
# Task tests: no change after the lock commit.
check "$task_patterns" "$lock_commit"

if (( ${#violations[@]} > 0 )); then
  printf 'locked file changed: %s\n' "${violations[@]}"
  exit 1
fi
exit 0
