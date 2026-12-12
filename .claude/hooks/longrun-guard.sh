#!/usr/bin/env bash
# PreToolUse hook: block edits to locked paths on a longrun task branch.
# Locked: paths in .claude/longrun.json and the task's committed lock list.

set -uo pipefail
source "$(dirname "$0")/longrun-lib.sh"

input="$(cat)"
file="$(jq -r '.tool_input.file_path // .tool_input.notebook_path // empty' <<<"$input" 2>/dev/null)"
[[ -z "$file" ]] && exit 0

lr_enter_root "$input" || exit 0
branch="$(lr_branch)"
lr_is_task_branch "$branch" || exit 0

root="$(pwd -P)"
case "$file" in
  /*) abs="$file" ;;
  *) abs="$root/$file" ;;
esac
# Fail closed when the path can't be resolved.
if ! abs="$(lr_resolve_path "$abs")" || [[ -z "$abs" ]]; then
  echo "longrun: can't resolve $file, so the edit is blocked." >&2
  exit 2
fi
[[ "$abs" == "$root/"* ]] || exit 0
rel="${abs#"$root"/}"

if lr_path_is_locked "$rel" "$branch"; then
  echo "longrun: $rel is locked for this task. Acceptance tests, CI config and .claude/ can't be edited by a worker. If the task can't be done without this change, follow the blocked steps in your agent instructions." >&2
  exit 2
fi
exit 0
