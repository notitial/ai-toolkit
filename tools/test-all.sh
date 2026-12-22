#!/bin/bash
# Runs every test suite under tools/, up to 4 at a time, and prints one pass/fail row per suite, in the listed order.
#   bash tools/test-all.sh                run all suites
#   bash tools/test-all.sh --quick        skip the slow ones (workspace-lock acquire, ~1.5 min)
#   bash tools/test-all.sh NAME [NAME…]   run only the named suites (names are the first column)
# A suite whose tool or install is missing (zsh, node_modules) shows as skip, never as pass; so does one that exits 77
# after finding a missing tool itself (a version check), the same way. Exit 1 if any suite fails,
# 2 on an unknown option or suite name (checked before anything runs).
# Suites run side by side, so one keeps to its own temp folder and HOME, takes a free port, never a fixed one, and leaves
# room in any time limit (or runs last, alone, as protected-paths-timed does).
# Adding a suite: add one `suite` line below and the same name to the Test suites list in tools/README.md.

set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd -P) || exit 2
QUICK=0
ONLY=" "
for a in "$@"; do
  case $a in
    --quick) QUICK=1 ;;
    -h | --help) sed -n '2,8p' "$0"; exit 0 ;;
    -*) echo "unknown option: $a" >&2; exit 2 ;;
    *) ONLY="$ONLY$a " ;;
  esac
done
LOG=$(mktemp -d "${TMPDIR:-/tmp}/test-all-XXXXXX") || exit 2
[ -n "$LOG" ] && [ -d "$LOG" ] || exit 2
trap 'rm -rf "$LOG"' EXIT

MAX=4
stop() {  # stop <exit code>: end every running suite, INT first so that it can clean up
  local pids sig p n
  trap '' INT TERM HUP
  pids=$(jobs -pr)
  for sig in INT TERM KILL; do
    for p in $pids; do kill -"$sig" -- "-$p" 2>/dev/null; done
    for n in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
      for p in $pids; do kill -0 -- "-$p" 2>/dev/null && { sleep 0.2; continue 2; }; done
      exit "$1"
    done
  done
  exit "$1"
}
trap 'stop 130' INT
trap 'stop 143' TERM
trap 'stop 129' HUP

RAN=0 FAILS="" PASSED=0 SKIPPED=0 LISTING=0 NAMES=" " WAITING=""
suite() {  # suite <name> <slow:0|1> <needs> <command>; needs is a command on PATH or dir:<path under the repo>
  local name=$1 slow=$2 needs=$3 cmd=$4 skip=""
  if [ "$LISTING" = 1 ]; then NAMES="$NAMES$name "; return; fi
  if [ "$ONLY" != " " ]; then case $ONLY in *" $name "*) ;; *) return ;; esac; fi
  RAN=$((RAN + 1))
  WAITING="$WAITING $name"
  if [ "$slow" = 1 ] && [ "$QUICK" = 1 ]; then skip="--quick"; else
    case $needs in
      dir:*) [ -d "$ROOT/${needs#dir:}" ] || skip="missing ${needs#dir:}: run npm install there" ;;
      *) command -v "$needs" >/dev/null 2>&1 || skip="needs $needs" ;;
    esac
  fi
  if [ -n "$skip" ]; then echo "SKIP: $skip" > "$LOG/$name.log"; echo "77 0" > "$LOG/$name.rc"; return; fi
  wait_below "$MAX"
  set -m  # its own process group, so an interrupt can stop all of it; off again at once, or Ctrl-C misses this script
  (
    start=$SECONDS
    (cd "$ROOT" && exec bash -c "$cmd") > "$LOG/$name.log" 2>&1
    echo "$? $((SECONDS - start))" > "$LOG/$name.tmp" && mv "$LOG/$name.tmp" "$LOG/$name.rc"
  ) < /dev/null &
  set +m
}

wait_below() {  # wait_below <n>: print the rows that are due until fewer than n suites run (bash 3.2 has no wait -n)
  while :; do
    set -- "$1" $(jobs -pr)
    rows
    [ $# -le "$1" ] && return
    sleep 0.2
  done
}

rows() {  # print the row of each suite that ended, up to the first one still running
  local name rc secs
  for name in $WAITING; do
    [ -f "$LOG/$name.rc" ] || return
    read -r rc secs < "$LOG/$name.rc"
    WAITING=${WAITING# $name}
    if [ "$rc" -eq 77 ]; then
      printf '%-24s skip  (%s)\n' "$name" "$(sed -n 's/^SKIP: //p' "$LOG/$name.log" | head -n 1)"; SKIPPED=$((SKIPPED + 1))
    elif [ "$rc" -eq 0 ]; then
      printf '%-24s pass  %4ss\n' "$name" "$secs"; PASSED=$((PASSED + 1))
    else
      printf '%-24s FAIL  %4ss  (exit %s)\n' "$name" "$secs" "$rc"; FAILS="$FAILS $name"
    fi
  done
}

suites() {
  suite audit-logger         0 bash                                  'bash tools/audit-logger/test-audit-logger.sh'
  suite build-kit            0 python3                               'python3 -I -B -m unittest discover -s tools/build-kit/tests'
  suite build-redirect       0 jq                                    'bash tools/build-redirect/test-build-redirect.sh'
  suite claude-wrapper       0 bash                                  'bash tools/claude-wrapper/test-claude-wrapper.sh'
  suite destructive-blocker  0 bash                                  'bash tools/destructive-blocker/test-destructive-blocker.sh'
  suite gh-block             0 bash                                  'bash tools/gh-block/test-gh-block.sh'
  suite git-mcp              0 node                                  'bash tools/git-mcp/test-server.sh'
  suite git-mcp-guard        0 bash                                  'bash tools/git-mcp-guard/test-git-mcp-guard.sh'
  suite git-mcp-redirect     0 bash                                  'bash tools/git-mcp-redirect/test-git-mcp-redirect.sh'
  suite github-mcp-guard     0 bash                                  'bash tools/github-mcp/test-guard.sh'
  suite install-copies       0 bash                                  'bash tools/test-install-copies.sh'
  suite protected-paths-guard 0 jq                                   'bash tools/protected-paths-guard/test-protected-paths-guard.sh --untimed'
  suite secret-detector      0 bash                                  'bash tools/secret-detector/test-secret-detector.sh'
  suite secret-redact-output 0 bash                                  'bash tools/secret-redact-output/test-secret-redact-output.sh'
  suite session-name         0 bash                                  'bash tools/session-name/test-restore.sh'
  suite slow-command-reminder 0 jq                                   'bash tools/slow-command-reminder/test-slow-command-reminder.sh'
  suite update-check         0 jq                                    'bash tools/update-check/test-update-check.sh'
  suite shell-parse          0 jq                                    'bash tools/shell-parse/test-shell-parse.sh'
  suite cleanup-claude       0 jq                                    'bash tools/cleanup-claude/test-cleanup.sh'
  suite claude-review        0 python3                               'python3 -I -B -m unittest discover -s tools/claude-review/tests'
  suite claude-proxy         0 python3                               'python3 -I -B tools/claude-proxy/test-claude-proxy.py'
  suite statusline           0 jq                                    'bash tools/test-statusline.sh'
  suite workspace-lock-guard 0 bash                                  'bash tools/workspace-lock/test-guard.sh'
  suite workspace-lock-lookup 0 bash                                 'bash tools/workspace-lock/test-lookup.sh'
  suite workspace-lock-wait  1 bash                                  'bash tools/workspace-lock/test-acquire.sh'
  suite ait                  0 zsh                                   'bash tools/test-ait.sh'
  suite overview             0 bash                                  'bash tools/overview/test.sh'
  # Held to a few seconds on the clock, close to what they need: last, with nothing beside it.
  [ "$LISTING" = 1 ] || wait_below 1
  suite protected-paths-timed 0 jq                                   'bash tools/protected-paths-guard/test-protected-paths-guard.sh --timed'
}

LISTING=1
suites
LISTING=0
UNKNOWN=0
for n in $ONLY; do
  case $NAMES in *" $n "*) ;; *) echo "unknown suite: $n (known:${NAMES% })" >&2; UNKNOWN=1 ;; esac
done
[ "$UNKNOWN" = 0 ] || exit 2

suites
wait_below 1
# A suite whose own shell was killed left no result: that is a failure, never a missing row.
for n in $WAITING; do [ -f "$LOG/$n.rc" ] || echo "137 0" > "$LOG/$n.rc"; done
rows

echo
echo "$PASSED passed, $(echo $FAILS | wc -w | tr -d ' ') failed, $SKIPPED skipped of $RAN"
for f in $FAILS; do
  echo
  # the failed cases first (shell suites print "FAIL ..." or "FAIL: ...", unittest "FAIL: ..." or "ERROR: ..."),
  # each with the indented detail lines a suite prints right under it
  echo "--- $f (failed cases) ---"
  cases=$(awk '/^(FAIL|ERROR)[: ]/ { d = 1; print; next } d && /^[ \t]/ { print; next } { d = 0 }' "$LOG/$f.log" | head -n 80)
  if [ -n "$cases" ]; then printf '%s\n' "$cases"; else echo "(no FAIL or ERROR line: see the tail)"; fi
  echo "--- $f (last 20 lines) ---"
  tail -n 20 "$LOG/$f.log"
done
[ -z "$FAILS" ]
