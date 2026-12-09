#!/usr/bin/env bash
# SessionStart hook: says when local main is behind origin/main, so work starts from what is
# merged. A spec can build on a PR merged since the last pull, and a branch cut from a stale main
# misses it. Prints nothing when main is current, or when origin can't be reached.
set -u
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
GIT_TERMINAL_PROMPT=0 timeout 15 git fetch --quiet origin main 2>/dev/null || exit 0
behind=$(git rev-list --count main..origin/main 2>/dev/null) || exit 0
[ "$behind" -gt 0 ] || exit 0
echo "Local main is $behind commit(s) behind origin/main. Bring it up to date before branching"
echo "or reading a spec against the repo: git fetch, then branch from origin/main."
