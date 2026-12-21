#!/bin/bash
# Tests for the chat overview plugin in tools/overview/plugin: its node specs, then `claude plugin validate` and `claude plugin test`.
#   bash tools/overview/test.sh
# Needs node 22.18 or later (it strips types by itself) and the claude CLI. Without either it exits 77, which tools/test-all.sh shows as skip.
# Nothing outside the checkout is touched: the specs use fake hosts and temp dirs.

set -u
HERE=$(cd "$(dirname "$0")" && pwd -P)
PLUGIN="$HERE/plugin"
command -v node >/dev/null 2>&1 || { echo "SKIP: needs node 22.18 or later" >&2; exit 77; }
command -v claude >/dev/null 2>&1 || { echo "SKIP: needs the claude CLI" >&2; exit 77; }
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' \
  || { echo "SKIP: needs node 22.18 or later, found $(node --version)" >&2; exit 77; }

export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
rc=0
step() { echo "== $1"; shift; "$@" || { echo "FAIL: $*" >&2; rc=1; }; }

step "node specs" node --test "$PLUGIN"/hooks/*.spec.ts
step "claude plugin validate" claude plugin validate "$PLUGIN"
step "claude plugin test" claude plugin test "$PLUGIN"
exit "$rc"
