#!/usr/bin/env bash
# Shared helpers for the longrun hooks.

lr_enter_root() {
  # $1: hook input JSON. cd to the repo root, or return 1 outside a repo.
  local cwd
  cwd="$(jq -r '.cwd // empty' <<<"$1" 2>/dev/null)"
  cd "${cwd:-${CLAUDE_PROJECT_DIR:-.}}" 2>/dev/null || return 1
  local root
  root="$(git rev-parse --show-toplevel 2>/dev/null)" || return 1
  cd "$root" || return 1
}

lr_branch() { git rev-parse --abbrev-ref HEAD 2>/dev/null; }

# Task branches are longrun/<job>/<task>. longrun/<job>/main is the integration branch.
lr_is_task_branch() {
  [[ "$1" =~ ^longrun/[^/]+/[^/]+$ && "$1" != */main ]]
}

lr_lock_file() {
  # $1: branch. Path of the lock list for this task.
  local job task
  job="$(cut -d/ -f2 <<<"$1")"
  task="$(cut -d/ -f3 <<<"$1")"
  echo "docs/longrun/$job/locks/$task.txt"
}

lr_integration_ref() {
  # $1: task branch. Prints the integration branch ref, remote copy first.
  local job ref
  job="$(cut -d/ -f2 <<<"$1")"
  for ref in "origin/longrun/$job/main" "longrun/$job/main"; do
    if git rev-parse -q --verify "$ref^{commit}" >/dev/null 2>&1; then
      echo "$ref"
      return 0
    fi
  done
  return 1
}

lr_trusted_config() {
  # $1: task branch. Config from the integration branch, which a worker can't change.
  local ref
  ref="$(lr_integration_ref "$1")" || return 1
  git show "$ref:.claude/longrun.json" 2>/dev/null
}

lr_resolve_path() {
  # $1: absolute path. Prints the physical path, also for a path that doesn't exist yet.
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1"
  else
    realpath -m "$1" 2>/dev/null
  fi
}

lr_locked_patterns() {
  # $1: branch. Prints 1 pattern per line: trusted config patterns, then committed task locks.
  lr_trusted_config "$1" | jq -r '.lockedPaths[]? // empty' 2>/dev/null
  local lock
  lock="$(lr_lock_file "$1")"
  # Read locks from HEAD so the test writer can still edit before its commit.
  git show "HEAD:$lock" 2>/dev/null | grep -v '^[[:space:]]*\(#\|$\)'
  git cat-file -e "HEAD:$lock" 2>/dev/null && echo "$lock"
}

lr_path_is_locked() {
  # $1: repo-relative path, $2: branch. A pattern ending in / is a prefix.
  # Compared in lowercase, because macOS file names ignore case.
  local path pattern
  path="$(tr '[:upper:]' '[:lower:]' <<<"$1")"
  while IFS= read -r pattern; do
    [[ -z "$pattern" ]] && continue
    pattern="$(tr '[:upper:]' '[:lower:]' <<<"$pattern")"
    if [[ "$pattern" == */ ]]; then
      [[ "$path" == "$pattern"* ]] && return 0
    else
      [[ "$path" == "$pattern" ]] && return 0
    fi
  done < <(lr_locked_patterns "$2")
  return 1
}
