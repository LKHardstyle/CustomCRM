#!/usr/bin/env bash
# SessionStart hook: puts the repo's Node (from .nvmrc, through fnm) first on PATH for every
# shell command the agent runs. It sets PATH once instead of loading fnm's shell integration,
# whose cd hook fails in the agent's shell and makes every `cd` exit 1.
set -u
command -v fnm >/dev/null || exit 0
[ -n "${CLAUDE_ENV_FILE:-}" ] || exit 0

project="${CLAUDE_PROJECT_DIR:-.}"
node_dir=$(cd "$project" && fnm exec --using="$project/.nvmrc" -- node -p "require('path').dirname(process.execPath)") || exit 0
# Git Bash on Windows needs a POSIX path on PATH.
if command -v cygpath >/dev/null; then node_dir=$(cygpath -u "$node_dir"); fi

printf 'export PATH=%q:"$PATH"\n' "$node_dir" >> "$CLAUDE_ENV_FILE"
