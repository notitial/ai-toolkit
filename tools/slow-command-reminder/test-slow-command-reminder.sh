#!/usr/bin/env bash
# test-slow-command-reminder.sh: behavioural tests for hooks/slow-command-reminder.sh. Run the hook under /bin/bash
# (3.2) and a current bash with HOOK_SHELL=<bash> (default: /bin/bash); HOOK=<path> tests another copy. The hook prints
# additionalContext or nothing, and always exits 0. HOME is a temp folder, so your own state plays no part.

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
HOOK="${HOOK:-$HERE/../../hooks/slow-command-reminder.sh}"
command -v jq >/dev/null 2>&1 || { echo "jq required" >&2; exit 2; }
PASS=0; FAIL=0
T=$(mktemp -d "${TMPDIR:-/tmp}/slowcmd-XXXXXX")
trap 'chmod -R u+w "$T"; rm -rf "$T"' EXIT
SD="$T/.local/state/claude-slow-command"

ok() { PASS=$((PASS + 1)); }
bad() { echo "FAIL  $1"; FAIL=$((FAIL + 1)); }
is() { if [ "$2" = "$3" ]; then ok; else bad "$1 — expected '$2', got '$3'"; fi; }
# run <event the reminder must name, or - for no output> <label> <stdin>
run() {
  _out=$(printf '%s' "$3" | HOME="$T" "${HOOK_SHELL:-/bin/bash}" "$HOOK" 2>/dev/null); _st=$?
  [ "$_st" = 0 ] || { bad "$2 — exit $_st"; return; }
  if [ "$1" = - ]; then is "$2" "" "$_out"; return; fi
  is "$2" "$1" "$(printf '%s' "$_out" | jq -r '.hookSpecificOutput
    | select(.additionalContext | startswith("That command took over a minute.") and endswith("when you normally would."))
    | .hookEventName' 2>/dev/null)"
}
inp() {  # inp <event> <session id> <duration_ms or ""> [extra JSON object]
  _x=${4:-}; [ -n "$_x" ] || _x="{}"
  jq -nc --arg e "$1" --arg s "$2" --arg d "$3" --argjson x "$_x" \
    '{hook_event_name: $e, session_id: $s, tool_name: "Bash", tool_input: {command: "SECRET-COMMAND"}}
     + (if $d == "" then {} else {duration_ms: ($d | tonumber)} end) + $x'
}
state() { mkdir -p "$SD"; printf '%s\n' "$2" > "$SD/$1"; }

run PostToolUse        "a slow command"                   "$(inp PostToolUse ok-1 60000)"
run PostToolUseFailure "a slow command that failed"       "$(inp PostToolUseFailure fail-1 300000 '{"is_interrupt":false,"error":"Exit code 1"}')"
run -                  "just under a minute"              "$(inp PostToolUse fast-1 59999)"
run -                  "no duration_ms"                   "$(inp PostToolUse none-1 "")"
run -                  "a failure with no duration_ms"    "$(inp PostToolUseFailure none-2 "" '{"error":"denied"}')"
run -                  "a user interrupt"                 "$(inp PostToolUseFailure int-1 300000 '{"is_interrupt":true}')"
run -                  "another event"                    "$(inp PreToolUse other-1 300000)"
run -                  "a string duration_ms"             "$(inp PostToolUse str-1 "" '{"duration_ms":"300000"}')"
run -                  "malformed input"                  'not json'
run -                  "empty input"                      ''
run -                  "array input"                      '[]'
is "a call that gets no reminder leaves no state" "fail-1 ok-1" "$(ls "$SD" | tr '\n' ' ' | sed 's/ $//')"

# The session id becomes a file name.
for id in ../escape a/b .hidden 'a b' ''; do run - "session id '$id'" "$(inp PostToolUse "$id" 300000)"; done
run -                  "session id with a newline"        "$(inp PostToolUse x 300000 '{"session_id":"a\nb"}')"
run -                  "no session id"                    "$(inp PostToolUse x 300000 '{"session_id":null}')"
[ -e "$SD/../escape" ] && bad "a session id left the state folder" || ok

# At most once every 10 minutes and 30 times per session, each session on its own.
now=$(date +%s)
run -                  "again at once"                    "$(inp PostToolUse ok-1 300000)"
run -                  "again at once, other event"       "$(inp PostToolUseFailure ok-1 300000)"
state gap "$((now - 540)) 1"
run -                  "9 minutes later"                  "$(inp PostToolUse gap 300000)"
state gap "$((now - 601)) 1"
run PostToolUse        "10 minutes later"                 "$(inp PostToolUse gap 300000)"
is "the count went up" 2 "$(cut -d' ' -f2 "$SD/gap")"
state cap "$((now - 601)) 29"
run PostToolUse        "the 30th reminder"                "$(inp PostToolUse cap 300000)"
state cap "$((now - 601)) 30"
run -                  "no 31st reminder"                 "$(inp PostToolUse cap 300000)"
state junk 'x y z'
run PostToolUse        "a broken state file starts over"  "$(inp PostToolUse junk 300000)"
grep -rqF SECRET-COMMAND "$SD" --exclude='*.env*' && bad "the state holds the command" || ok

# Old state files go; recent ones stay.
state old "1 1"; touch -t 202001010000 "$SD/old"
run PostToolUse        "a new session"                    "$(inp PostToolUse new-1 300000)"
[ -e "$SD/old" ] && bad "a state file from long ago is still there" || ok
[ -e "$SD/ok-1" ] && ok || bad "a recent state file is gone"

# No state, no reminder: nothing would limit it.
if [ "$(id -u)" != 0 ]; then
  chmod 555 "$SD"
  run -                "the state folder cannot be written" "$(inp PostToolUse ro-1 300000)"
  chmod 755 "$SD"
fi

echo "pass $PASS   fail $FAIL"
[ "$FAIL" = 0 ]
