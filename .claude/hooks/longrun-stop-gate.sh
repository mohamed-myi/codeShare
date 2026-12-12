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

# Test-writer phase: the locked tests must fail until the feature exists, so only lint runs.
# The phase comes from tasks.json on the integration branch, which a worker can't change.
lr_is_test_phase() {
  local integration job task status
  integration="$(lr_integration_ref "$branch")" || return 1
  job="$(cut -d/ -f2 <<<"$branch")"; task="$(cut -d/ -f3 <<<"$branch")"
  status="$(git show "$integration:docs/longrun/$job/tasks.json" 2>/dev/null \
    | jq -r --arg t "$task" '.tasks[]? | select(.id == $t) | .status' 2>/dev/null)" || return 1
  [[ "$status" == "tests" ]]
}

checks=(typecheck lint testAffected)
lr_is_test_phase && checks=(lint)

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
