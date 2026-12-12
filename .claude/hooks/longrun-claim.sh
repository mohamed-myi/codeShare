#!/usr/bin/env bash
# Worker: claim the next free entry of the job's queue. Prints the entry as JSON.
# A claim is a new branch under longrun-claims/, so only 1 worker can win an entry.
# Usage: longrun-claim.sh <job>   Exit 1 when nothing is free.

set -uo pipefail
job="${1:?usage: longrun-claim.sh <job>}"
[[ "$job" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "bad job name" >&2; exit 2; }
cd "$(git rev-parse --show-toplevel)" || exit 2

git fetch origin --quiet "longrun/$job/main" || { echo "can't fetch the integration branch" >&2; exit 2; }
queue="$(git show "FETCH_HEAD:docs/longrun/$job/queue.jsonl" 2>/dev/null)" || { echo "no queue" >&2; exit 1; }
taken="$(git ls-remote origin "refs/heads/longrun-claims/$job/*" | awk '{print $2}')"

while IFS= read -r entry; do
  [[ -z "$entry" ]] && continue
  id="$(jq -r '.id // empty' <<<"$entry")"
  [[ "$id" =~ ^q[0-9]+$ ]] || continue
  ref="refs/heads/longrun-claims/$job/$id"
  grep -qxF "$ref" <<<"$taken" && continue
  # A unique commit per worker, so a second push to the same ref is rejected.
  sha="$(git commit-tree "FETCH_HEAD^{tree}" -p FETCH_HEAD -m "claim $id $(hostname) $$ $(date +%s%N) $RANDOM")" || exit 2
  if git push --quiet origin "$sha:$ref" 2>/dev/null; then
    echo "$entry"
    exit 0
  fi
done <<<"$queue"
exit 1
