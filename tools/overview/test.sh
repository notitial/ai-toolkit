#!/bin/bash
# Tests for the chat overview plugin in tools/overview/plugin: its node specs, then `claude plugin validate` with its type errors, and `claude plugin test`.
#   bash tools/overview/test.sh
# Needs node 22.18 or later (it strips types by itself) and the claude CLI. Without either it exits 77, which tools/test-all.sh shows as skip; with CI set it fails instead, so CI never passes on a skip.
# The specs use fake hosts and temp dirs, and the claude CLI gets an empty config folder, so your own ~/.claude plays no part.

set -u
skip() { echo "SKIP: $1" >&2; [ -z "${CI:-}" ] || exit 1; exit 77; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
PLUGIN="$HERE/plugin"
command -v node >/dev/null 2>&1 || skip "needs node 22.18 or later"
command -v claude >/dev/null 2>&1 || skip "needs the claude CLI"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' \
  || skip "needs node 22.18 or later, found $(node --version)"

export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
CLAUDE_CONFIG_DIR=$(mktemp -d) || exit 1
export CLAUDE_CONFIG_DIR
trap 'rm -rf "$CLAUDE_CONFIG_DIR"' EXIT
rc=0
step() { echo "== $1"; shift; "$@" || { echo "FAIL: $*" >&2; rc=1; }; }

step "node specs" node --test "$PLUGIN"/hooks/*.spec.ts
step "claude plugin validate" claude plugin validate "$PLUGIN"
# Validate typechecks every .ts file here, the specs and the fake host included, but only warns. It has no types for node, so node's own names are left out; that
# it names them shows that it still typechecks.
types() {
  local out
  out=$(claude plugin validate "$PLUGIN" 2>&1)
  grep -q 'error TS2591: ' <<<"$out" || { echo "claude plugin validate no longer typechecks the specs" >&2; return 1; }
  ! grep 'error TS' <<<"$out" | grep -v "error TS2591: \|Cannot find name 'setImmediate'"
}
step "types" types
step "claude plugin test" claude plugin test "$PLUGIN"
exit "$rc"
