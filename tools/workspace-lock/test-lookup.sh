#!/usr/bin/env bash
# test-lookup.sh: which lock a call acts on, and the lock an ended session frees. The lock script (find_lock_dir) and
# the guard (walk_up, script_lock_dir) each hold a copy of the lookup, so every case runs both, the way Claude Code
# does: the guard judges the call from the cwd, then the script runs there.
#
# Usage: bash tools/workspace-lock/test-lookup.sh      GUARD=<path> / WL_SCRIPT=<path> test other copies.
# Exit 0 = all pass, 1 = any fail. A few seconds.

set -u
set -f

HERE=$(cd "$(dirname "$0")" && pwd)
GUARD="${GUARD:-$HERE/../../hooks/workspace-lock-guard.sh}"
WL_SCRIPT="${WL_SCRIPT:-$HERE/workspace-lock.sh}"
GUARD_BASH="${GUARD_BASH:-/bin/bash}"   # the hook runs under macOS's bash 3.2
command -v jq >/dev/null 2>&1 || { echo "jq required" >&2; exit 2; }

T=$(mktemp -d "${TMPDIR:-/tmp}/locklookup-XXXXXX") && T=$(cd "$T" && pwd -P) || exit 2
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/home/.claude/tools"
ln -s "$WL_SCRIPT" "$T/home/.claude/tools/workspace-lock.sh"
LS='$HOME/.claude/tools/workspace-lock.sh'
A=aaaaaaaa-0000-4000-8000-000000000001; IDA=solo-aaaaaaaa
B=bbbbbbbb-0000-4000-8000-000000000002; IDB=solo-bbbbbbbb

PASS=0; FAIL=0
check() { if [ "$2" = 0 ]; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); echo "FAIL  $1${OUT:+ ($OUT)}"; fi; }
is()    { [ "$2" = "$3" ]; check "$1: expected '$3', got '$2'" $?; }

# clean <command…>: no WORKSPACE_LOCK_* from the caller's shell; ENVDIR, when set, is the WORKSPACE_LOCK_DIR.
ENVDIR=""
clean() {
  env -u WORKSPACE_LOCK_DIR -u WORKSPACE_LOCK_ID -u WORKSPACE_LOCK_BYPASS -u WORKSPACE_LOCK_LOG \
    -u WORKSPACE_LOCK_WEDGE_GRACE -u WORKSPACE_LOCK_INIT_LEASE -u WORKSPACE_LOCK_TEST_POLL \
    HOME="$T/home" CLAUDE_CODE_ENTRYPOINT=cli WORKSPACE_LOCK_MAX_WAIT=0 \
    ${ENVDIR:+"WORKSPACE_LOCK_DIR=$ENVDIR"} "$@"
}
# ask_guard <cwd> <sid> <command>: sets DEC to allow, deny or ask.
ask_guard() {
  _j=$(jq -nc --arg c "$1" --arg s "$2" --arg m "$3" \
    '{hook_event_name:"PreToolUse",tool_name:"Bash",cwd:$c,session_id:$s,permission_mode:"default",tool_input:{command:$m}}')
  DEC=$(printf '%s' "$_j" | clean "$GUARD_BASH" "$GUARD" 2>/dev/null | jq -r '.hookSpecificOutput.permissionDecision // empty')
  DEC=${DEC:-allow}
}
# call <cwd> <sid> <lock script arguments>: the guard, then the script from the cwd unless it was denied (an ask
# counts as the person's yes). Sets DEC, OUT and RC.
call() {
  ask_guard "$1" "$2" "$LS $3"
  OUT=""; RC=1
  [ "$DEC" = deny ] || { OUT=$(cd "$1" && clean "$WL_SCRIPT" $3 2>&1); RC=$?; }
}
holder()  { cat "$1/.workspace-lock/lock.d/holder" 2>/dev/null; }
reg()     { cat "$1/.workspace-lock/sessions/$2" 2>/dev/null; }
folders() { find "$1" -name .workspace-lock -prune -print | sed "s|^$1||" | sort | tr '\n' ' '; }   # every lock folder under $1
repo()    { mkdir -p "$T/$1/.git" "$T/$1/sub/deep"; printf '%s' "$T/$1"; }
stale()   { for _f in eta_epoch heartbeat_epoch; do echo $(( $(date -u +%s) - 4000 )) > "$1/.workspace-lock/lock.d/$_f"; done; }

# --- From a subfolder, with and without an empty leftover lock folder there
for left in none leftover; do
  R=$(repo "sub_$left"); D="$R/sub/deep"; want="/.workspace-lock "
  if [ "$left" = leftover ]; then
    mkdir -p "$D/.workspace-lock"; echo '{"state":"free"}' > "$D/.workspace-lock/status.json"; want="/.workspace-lock /sub/deep/.workspace-lock "
  fi
  call "$D" $A "acquire --id $IDA --eta 30m"
  is "$left: acquire from a subfolder takes the root lock" "$(holder "$R")" $IDA
  is "$left: and registers the session there" "$(reg "$R" $A)" $IDA
  is "$left: and makes no lock folder in the subfolder" "$(folders "$R")" "$want"
  ask_guard "$D" $A "touch f"; is "$left: the holder may then mutate from the subfolder" "$DEC" allow
  ask_guard "$D" $B "touch f"; is "$left: another session may not" "$DEC" deny
  call "$D" $B status
  case "$OUT" in *"\"$IDA\""*) true ;; *) false ;; esac; check "$left: status shows the root lock's holder" $?
  call "$D" $A "heartbeat --id $IDA --phase build"
  is "$left: heartbeat reaches the root lock" "$RC $(cat "$R/.workspace-lock/lock.d/phase")" "0 build"
  call "$D" $B "release --id $IDB"
  [ "$RC" != 0 ] && [ "$(holder "$R")" = $IDA ]; check "$left: another session's release is refused" $?
  call "$D" $A "release --id solo-typo"
  is "$left: a refused release keeps the registration" "$RC $(reg "$R" $A)" "1 $IDA"
  call "$D" $A "release --id $IDA"
  is "$left: release frees the root lock" "$OUT" "RELEASED $IDA"
  [ ! -e "$R/.workspace-lock/lock.d" ] && [ -z "$(reg "$R" $A)" ]; check "$left: lock and registration are gone" $?
  call "$D" $A "release --id $IDA"
  is "$left: FREE is said of the root lock" "$RC $OUT" "0 FREE (nothing to release)"
  call "$R" $A "acquire --id $IDA --eta 30m"
  call "$D" $A "release --id $IDA"
  is "$left: taken at the root, released from the subfolder" "$OUT$(holder "$R")" "RELEASED $IDA"
  call "$R" $A "acquire --id $IDA --eta 30m"; stale "$R"
  call "$D" $B "clear --id $IDB --holder $IDA"
  is "$left: clear asks and clears the root lock" "$DEC $OUT$(holder "$R")" "ask CLEARED $IDA"
done

# --- Under .archive/: the repo's lock, also past an old lock left in there; a project archived whole has its own
R=$(repo arch); D="$R/.archive/old/work"
mkdir -p "$D" "$R/.archive/old/.workspace-lock/lock.d"; echo solo-old > "$R/.archive/old/.workspace-lock/lock.d/holder"
call "$D" $A "acquire --id $IDA"
is ".archive/: acquire takes the repo's lock" "$(holder "$R") $(reg "$R" $A)" "$IDA $IDA"
is ".archive/: and makes no folder there" "$(folders "$R/.archive/old/work")" ""
call "$D" $A "release --id $IDA"; is ".archive/: release frees it" "$OUT" "RELEASED $IDA"
is ".archive/: the old lock is untouched" "$(holder "$R/.archive/old")" solo-old
mkdir -p "$R/.archive/proj/.git" "$R/.archive/proj/src"
call "$R/.archive/proj/src" $A "acquire --id $IDA"
is ".archive/: a project archived whole has its own lock" "$(holder "$R/.archive/proj") $(reg "$R/.archive/proj" $A)" "$IDA $IDA"
mkdir -p "$T/nogit_arch/.archive/x"
call "$T/nogit_arch/.archive/x" $A "acquire --id $IDA"
[ "$RC" = 1 ] && [ -z "$(holder "$T/nogit_arch/.archive/x")" ]; check ".archive/ with no repo around it: acquire is refused" $?

# --- A repo inside a repo (.git is a file in a submodule): the held outer lock counts for it, else its own root
R=$(repo outer); I="$R/mod"; mkdir -p "$I/src"; echo "gitdir: ../.git/modules/mod" > "$I/.git"
call "$R" $B "acquire --id $IDB"
call "$I/src" $A "acquire --id $IDA"
is "nested repo: a held outer lock is the one waited for" "$RC $(holder "$R")" "2 $IDB"
is "nested repo: and the inner repo gets no folder" "$(folders "$R")" "/.workspace-lock "
call "$R" $B "release --id $IDB"
call "$I/src" $A "acquire --id $IDA"
is "nested repo: with the outer lock free, its own root" "$(holder "$I") $(reg "$I" $A)$(holder "$R")" "$IDA $IDA"

# --- A held lock in a folder above several repos
W="$T/above"; mkdir -p "$W/one/.git" "$W/two/.git" "$W/two/src"
call "$W" $A "acquire --id $IDA"
is "above several repos, no git there: the cwd's own folder" "$(holder "$W") $(folders "$W")" "$IDA /.workspace-lock "
ask_guard "$W/one" $B "touch f"; is "above several repos: it guards each of them" "$DEC" deny
call "$W/two/src" $A "release --id $IDA"
is "above several repos: the holder releases it from inside one" "$OUT$(holder "$W")" "RELEASED $IDA"
call "$W/two/src" $A "acquire --id $IDA"
is "above several repos: while it is free, a repo inside takes its own" "$(holder "$W/two")$(holder "$W")" $IDA

# --- No git at all: the cwd, and a held one is found from below
W="$T/nogit"; mkdir -p "$W/sub"
call "$W" $A "acquire --id $IDA"; is "no git: the cwd's own folder" "$(holder "$W")" $IDA
call "$W/sub" $A "release --id $IDA"; is "no git: a held lock is found from a subfolder" "$OUT" "RELEASED $IDA"
mkdir -p "$T/other/.git"
call "$T/other" $A "release --id $IDA"
[ "$RC" = 1 ] && [ "${OUT#*nothing to release: no lock folder}" != "$OUT" ]; check "release in a repo with no lock folder is an error, not FREE" $?
is "and makes none" "$(folders "$T/other")" ""

# --- WORKSPACE_LOCK_DIR wins over a nearer lock and over the git root
R=$(repo envrepo); ENVDIR="$T/envws/.workspace-lock"; mkdir -p "$T/envws"
call "$R/sub" $A "acquire --id $IDA"
is "WORKSPACE_LOCK_DIR: the script and the guard use it" "$(holder "$T/envws") $(reg "$T/envws" $A)$(folders "$R")" "$IDA $IDA"
call "$R/sub" $A "release --id $IDA"; is "WORKSPACE_LOCK_DIR: release too" "$OUT" "RELEASED $IDA"
ENVDIR=""

# --- /private/tmp and /tmp are one place on macOS
if [ -d /private/tmp ] && P=$(mktemp -d /private/tmp/locklookup-XXXXXX); then
  mkdir -p "$P/.git" "$P/sub"
  call "$P/sub" $A "acquire --id $IDA"
  call "${P#/private}/sub" $A "release --id $IDA"
  is "/private/tmp and /tmp: one lock" "$OUT$(reg "$P" $A)" "RELEASED $IDA"
  rm -rf "$P"
fi

# --- SessionEnd ---------------------------------------------------------------------------------------------------
# hook <stdin text>: sets OUT and RC.
hook() { OUT=$(printf '%s' "$1" | clean "$GUARD_BASH" "$GUARD" 2>/dev/null); RC=$?; }
end_json() { jq -nc --arg c "$1" --arg s "$2" --arg r "${3:-other}" '{hook_event_name:"SessionEnd",cwd:$c,session_id:$s,reason:$r}'; }
tree()   { (cd "$1" && { find . | sort; find . -type f -exec cksum {} + | sort; }); }
# untouched <label> <root> <stdin text>: exit 0, silent, nothing changed on disk (the log included)
untouched() {
  _t0=$(tree "$2"); hook "$3"
  [ "$RC" = 0 ] && [ -z "$OUT" ] && [ "$(tree "$2")" = "$_t0" ]; check "session end, $1: silent, nothing changes" $?
}
for where in "" /sub/deep; do
  R=$(repo "end$(printf '%s' "$where" | tr -d /)"); call "$R" $A "acquire --id $IDA --eta 2h"
  hook "$(end_json "$R$where" $A)"
  is "session end at '$where': exit 0, silent" "$RC$OUT" 0
  is "session end at '$where': only log, mirror and folders stay" "$(cd "$R/.workspace-lock" && find . -type f | sort | tr '\n' ' ')" "./status.json ./workspace-lock.log "
  is "session end at '$where': the mirror says free" "$(jq -r .state "$R/.workspace-lock/status.json")" free
  is "session end at '$where': one log line" "$(cut -d' ' -f3- "$R/.workspace-lock/workspace-lock.log")" "workspace-lock-guard  SESSION-END sid=$A RELEASED $IDA"
done
untouched "lock already free" "$R" "$(end_json "$R" $A)"
call "$R" $A "acquire --id $IDA"
untouched "another session" "$R" "$(end_json "$R" $B)"
untouched "not JSON" "$R" "not json"
untouched "empty input" "$R" ""
untouched "a JSON array" "$R" "[1]"
untouched "no session id" "$R" "{\"hook_event_name\":\"SessionEnd\",\"cwd\":\"$R\"}"
untouched "another event of the holder" "$R" "$(end_json "$R" $A | sed s/SessionEnd/Stop/)"
echo solo- > "$R/.workspace-lock/lock.d/holder"
untouched "no session id, a bare solo- holder" "$R" "{\"hook_event_name\":\"SessionEnd\",\"cwd\":\"$R\"}"
R=$(repo end_team); call "$R" $A "acquire --id team-20260101"
is "a team id is held and registered" "$(holder "$R") $(reg "$R" $A)" "team-20260101 team-20260101"
untouched "a member of the team that holds it" "$R" "$(end_json "$R" $A)"
R=$(repo end_none); untouched "no lock folder at all" "$R" "$(end_json "$R/sub" $A)"
R=$(repo end_noscript); call "$R" $A "acquire --id $IDA"
mv "$T/home/.claude/tools/workspace-lock.sh" "$T/home/off"; hook "$(end_json "$R" $A)"; mv "$T/home/off" "$T/home/.claude/tools/workspace-lock.sh"
is "session end, no lock script installed: exit 0, lock and registration kept" "$RC$OUT $(holder "$R") $(reg "$R" $A)" "0 $IDA $IDA"
grep -q "SESSION-END sid=$A .*workspace-lock.sh" "$R/.workspace-lock/workspace-lock.log"; check "session end, no lock script installed: logged" $?

echo "workspace-lock-lookup: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
