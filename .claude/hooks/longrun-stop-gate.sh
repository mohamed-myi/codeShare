#!/usr/bin/env bash
# Stop hook: a longrun worker can't finish while its checks fail.
# Exit 2 sends stderr back to the agent. Only active on task branches.

set -uo pipefail
source "$(dirname "$0")/longrun-lib.sh"

input="$(cat)"
lr_enter_root "$input" || exit 0
branch="$(lr_branch)"
lr_is_task_branch "$branch" || exit 0

# A blocked worker may stop. The orchestrator parks the task.
[[ -s .longrun/blocked ]] && exit 0

# Commands come from the integration branch, so a worker can't swap them.
if ! config="$(lr_trusted_config "$branch")" || [[ -z "$config" ]]; then
  echo "longrun: can't read .claude/longrun.json from the integration branch, so the stop check can't run." >&2
  exit 2
fi

# Test-writer state: the branch only adds locked tests, which must fail until the
# feature exists. Only lint runs then.
lr_only_locked_tests() {
  local integration lock job task path
  integration="$(lr_integration_ref "$branch")" || return 1
  lock="$(lr_lock_file "$branch")"
  [[ -s "$lock" ]] || return 1
  job="$(cut -d/ -f2 <<<"$branch")"; task="$(cut -d/ -f3 <<<"$branch")"
  while IFS= read -r -d '' path; do
    [[ "$path" == "$lock" || "$path" == "docs/longrun/$job/blocked/$task.md" ]] && continue
    grep -qxF -- "$path" "$lock" || return 1
  done < <(git -c core.quotePath=false diff -z --name-only "$integration"; git ls-files -z --others --exclude-standard)
  return 0
}

checks=(typecheck lint testAffected)
lr_only_locked_tests && checks=(lint)

for name in "${checks[@]}"; do
  cmd="$(jq -r --arg n "$name" '.commands[$n] // empty' <<<"$config")"
  [[ -z "$cmd" ]] && continue
  if ! output="$(bash -c "$cmd" 2>&1)"; then
    {
      echo "longrun stop check failed: $name ($cmd)"
      tail -n 60 <<<"$output"
      echo "Fix this before you finish. If you can't, follow the blocked steps in your agent instructions."
    } >&2
    exit 2
  fi
done
exit 0
