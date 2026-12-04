---
description: "Turn the local Claude proxy commands on (cc-proxy, claude-proxy, code-proxy) by writing ~/.claude/proxy/aliases.zsh, which tools/shell-init.zsh loads; /setup-proxy undo stops the proxy and removes everything. User-invoked: run /setup-proxy from the live ai-toolkit checkout, or /setup-proxy undo."
disable-model-invocation: true
---

# Setup Proxy

A local forwarding proxy for Claude Code (`tools/claude-proxy/claude-proxy.py`, [tools README](../../../tools/README.md)) and three commands that use it. The file `~/.claude/proxy/aliases.zsh` is the on/off switch: `tools/shell-init.zsh` sources it when it exists, and with no file no proxy command exists. Only `claude-proxy` and `code-proxy` get `ANTHROPIC_BASE_URL`, on that one command: never exported, never in an rc or settings file. This skill edits no rc or settings file.

## Input

- Nothing: turn the commands on (Steps 1-6).
- `undo`: turn them off (Undo).

## Step 1: The script

The script is `tools/claude-proxy/claude-proxy.py` in the repo root, as an absolute path. Stop if the root is a `/tmp` clone (the aliases would break when it is wiped): ask the user to run this from the live checkout. Stop if the path contains a `'`: the aliases file holds the path in single quotes.

## Step 2: python3

`python3 -I -c 'import sys; print(sys.version_info >= (3, 9))'` must print `True`.

## Step 3: The port

`python3 -I <script> status`: exit 0 means this proxy runs: fine on port 4010, but on another port the aliases would fail, so stop and tell the user to run `python3 -I <script> stop` first; exit 1 with nothing on stderr means port 4010 is free; exit 1 with "not this proxy" on stderr means something else holds the port: stop and say so.

## Step 4: The names

If `~/.claude/proxy/aliases.zsh` does not exist, run `zsh -i -c 'whence -w cc-proxy claude-proxy code-proxy'`: all three must say `none`. Otherwise stop and name the ones that exist: a command, function or alias that is not ours is never replaced. If the file exists it is ours and Step 5 rewrites it.

## Step 5: Write the file

Stop if `~/.claude/proxy` is a symlink. `mkdir -p -m 700 ~/.claude/proxy`, then write `~/.claude/proxy/aliases.zsh` with `<script>` filled in, and `chmod 600` it:

```zsh
cc-proxy() { python3 -I '<script>' "$@"; }
claude-proxy() {
  python3 -I '<script>' start --if-needed || return
  ANTHROPIC_BASE_URL=http://127.0.0.1:4010 claude "$@"
}
code-proxy() {
  python3 -I '<script>' start --if-needed || return
  _ait_acct_prep_code "$HOME/.vscode-proxy" || return
  ANTHROPIC_BASE_URL=http://127.0.0.1:4010 code --user-data-dir "$HOME/.vscode-proxy" "$@"
}
```

`_ait_acct_prep_code` is the helper `code-<account>` uses (`tools/accounts.zsh`): it links the main VS Code settings, keybindings, snippets, tasks, mcp.json, prompts, history and open tabs into `~/.vscode-proxy` (macOS only: it reads `~/Library/Application Support/Code/User`). A change made in the `code-proxy` window to one of those writes through to the main VS Code.

## Step 6: Check and show usage

Run `zsh -i -c 'whence -w cc-proxy claude-proxy code-proxy'` again: it must say `function` three times. If it says `none`, `~/.zshrc` does not source `~/.claude/tools/shell-init.zsh`: say so and point to `/setup-toolkit`, which adds that line. Edit nothing.

Then tell the user, in a few lines:
- `cc-proxy start`, `stop`, `status`, `logs`. The log is quiet: a line for start, stop and each problem, never a request that went well.
- `claude-proxy [args]` is `claude` through the proxy, starting it when it is not running; `code-proxy [args]` is a separate VS Code app (data dir `~/.vscode-proxy`) through it. The proxy never stops by itself.
- Open terminals need a new tab, or `exec zsh`.
- Terminals opened inside a `code-proxy` window inherit `ANTHROPIC_BASE_URL`, as part of that session. Not verified: that the Claude Code extension inside that window uses it.
- The same folder open in the `code-proxy` app and in the main VS Code at once means the last window closed wins: quit one before opening the folder in the other.

## Undo

Run `python3 -I <script> undo` (Step 1 gives `<script>`) and report what it says. It stops the proxy, then deletes `~/.claude/proxy` (the aliases, pid file and logs) and `~/.vscode-proxy`, and nothing else. It refuses, changing nothing, while a VS Code app runs on `~/.vscode-proxy` (tell the user to quit it with Cmd+Q and run undo again) or when either path is a symlink (tell them; never delete it by hand on their behalf). Shells that are already open keep the commands until they are restarted.

## Stop Conditions

- Never edit `~/.zshrc`, `~/.zprofile`, `~/.zshenv` or a settings file.
- Never replace a command, function or alias that is not ours.
- Never stop or kill a process by hand: only `python3 -I <script> stop` and `undo` stop the proxy.
