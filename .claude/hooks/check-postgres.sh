#!/usr/bin/env bash
# SessionStart hook: the API's database tests need Postgres on 127.0.0.1:5432 (compose.yaml).
# Says so up front when it isn't reachable, instead of letting the first test run find out.
# Prints nothing when it is.
set -u
if (exec 3<>/dev/tcp/127.0.0.1/5432) 2>/dev/null; then exit 0; fi
echo "Postgres is not reachable on 127.0.0.1:5432, so the database tests will fail."
echo "Start it with \`pnpm db:up\`. If that can't reach Docker, start Docker Desktop first."
