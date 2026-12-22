#!/bin/bash
# PostToolUse and PostToolUseFailure hook (matcher "Bash"): after a command that took over a minute, remind the model
# not to sit and wait for the next long one, and to make slow commands finish sooner. Both events, because a long test
# run that fails arrives on the failure one.
#
# Why: most command time goes to a few long waits, such as a test suite of 5 to 10 minutes that the model watches. The
# text is adapted from Anthropic's prompting guide for Opus 5.6.
#
# What it prints: hookSpecificOutput.additionalContext, which the model reads beside the tool result. Only when the
# input's duration_ms (optional; it excludes permission prompts) is a minute or more, never for a user interrupt, and
# at most once every 10 minutes and 30 times per session. A denied call never ran, so it reaches neither event.
#
# State: ~/.local/state/claude-slow-command/<session id>, holding the time of the last reminder and the count, never the
# command. Files older than 3 days are dropped. If the state cannot be written there is no reminder, since nothing
# would limit it.
#
# Fail-open: no set -e, every path exits 0, and no output means no reminder. bash 3.2.

MIN_MS=60000 GAP_S=600 MAX=30

command -v jq >/dev/null 2>&1 || exit 0
[ -n "${HOME:-}" ] || exit 0
found=$(jq -r --argjson min "$MIN_MS" 'select(type == "object")
  | select((.duration_ms | type) == "number" and .duration_ms >= $min and .is_interrupt != true)
  | select(.hook_event_name == "PostToolUse" or .hook_event_name == "PostToolUseFailure")
  | "\(.hook_event_name) \(.session_id // "")"' 2>/dev/null) || exit 0
event=${found%% *} sid=${found#* }
case $sid in '' | *[!A-Za-z0-9_-]*) exit 0 ;; esac

SD="$HOME/.local/state/claude-slow-command"
now=$(date +%s)
last=0 count=0
[ -f "$SD/$sid" ] && read -r last count < "$SD/$sid" 2>/dev/null
case $last in '' | *[!0-9]*) last=0 ;; esac
case $count in '' | *[!0-9]*) count=0 ;; esac
[ $((now - last)) -ge "$GAP_S" ] && [ "$count" -lt "$MAX" ] || exit 0
(umask 077; mkdir -p "$SD" && printf '%s %s\n' "$now" $((count + 1)) > "$SD/$sid") 2>/dev/null || exit 0
find "$SD" -type f -mtime +3 -exec rm -f {} + 2>/dev/null

text="That command took over a minute. From now on, don't sit and wait for a long command: start test suites, builds \
and other commands likely to take minutes in the background, carry on with work that doesn't depend on the result, and \
read the result when it finishes. Make slow commands finish sooner too. Still run every test and check you normally \
would, just as often, including the slow ones. Split slow commands, such as test suites, into parts that don't depend \
on each other and run them at the same time. When you write a script to check or measure something, make it finish in \
about a minute, unless you need a longer run to get a reliable answer. Don't save time in a way that could overload \
the computer, damage the user's project, or make the results less reliable. Don't edit files a running test or build \
is reading, and never report a result before the command has finished. Still ask for authorization when you normally \
would."
jq -nc --arg e "$event" --arg t "$text" '{hookSpecificOutput: {hookEventName: $e, additionalContext: $t}}' 2>/dev/null
exit 0
