# GitHub MCP

The official [github/github-mcp-server](https://github.com/github/github-mcp-server), pinned at **v2.4.1**, run over
stdio in every session (user scope). macOS on Apple silicon only: the launcher reads the token from the Keychain and
the install fetches the Darwin arm64 build.

It relies on the toolkit's tooling: the zsh helpers `ghm-status` and `ghm-test` (`tools/ait.zsh`) and the
install-time settings file `~/.claude/install.conf`, which the person writes and the guard and launcher read when they
run (`github_write_owners`, `github_keychain_account`, and the optional `github_projects`).

| File | What it is |
|---|---|
| `launch` | The launcher, run from this checkout: `claude mcp add --scope user github -- <checkout>/tools/github-mcp/launch` |
| `guard.sh` | The PreToolUse guard for the tools of the `github` MCP server, run from this checkout through the hook entry `/setup-toolkit` writes |
| `bin/github-mcp-server` | The pinned server binary, downloaded by hand (see Install); not tracked (`.gitignore`) |
| `server.sha256` | The binary's hash, one `shasum -a 256` line (`<64 hex>  github-mcp-server`), tracked and reviewed with the code; the launcher runs the binary only if it matches |
| `test-guard.sh` | Tests for both, including a check that the guard's tool list equals the launcher's |

Nothing is copied or root-owned: the launcher and the guard run from the live checkout, which stays on `main` and moves
only with `git pull --ff-only` after a merge. A merge plus that pull is the install. Agents edit in `/tmp` clones, never
in the live checkout (`CLAUDE.md`, "Where agents edit"); `hooks/protected-paths-guard.sh` and the checkout's
`.protected-checkout` marker (ADR 0017) deny the editing tools, git MCP and simple Bash writes there. Both the launcher and the guard also turn themselves off unless the checkout is reviewed code: on `main`, no
tracked file changed, `HEAD` on `origin/main`, and the files they run equal to their committed blobs (`guard.sh` and
`launch` for the guard; those two and `server.sha256` for the launcher), so a `skip-worktree` flag hides nothing. The launcher then compares the binary to `server.sha256` before it
reads the token. It refuses to start; the guard denies every call, reads included. The guard's hook command is
`/bin/bash -p '<checkout>/tools/github-mcp/guard.sh' || exit 2`, so a guard that cannot start blocks the call. Both
scripts clear the git and developer environment and call git and the system tools by absolute path. The guard is
deliberately not in `hooks/`, which `/setup-toolkit` symlinks into `~/.claude/hooks`.

## Layers

1. **Token:** a classic PAT, scopes `repo` and `project`, 180 days, keychain service `mcp-github`, account `<keychain-account>` (the `github_keychain_account` install setting). It reaches
   every repo you can, with merge and push power, and every Project you own or can reach in an organization. The
   layers below are the only fences. `repo` covers the issue, sub-issue and label tools; `project` covers
   `projects_write`, and includes the `read:project` that `projects_list` and `projects_get` need (the binary's own
   `github-mcp-server list-scopes`, which runs without a token). A fine-grained token has a single resource owner, so
   it would reach only that owner's repos and Projects, and every other write owner would be cut off.
2. **Launcher:** runs under `sh -p`, so the shell ignores an exported `SHELLOPTS` (`xtrace` would print the token),
   exported functions (an exported `cd` would undo the `cd` below), `BASH_ENV` and `ENV`. Stage one re-execs it
   under `env -i` with `HOME` from the user record (`dscl`), `TMPDIR` from `getconf DARWIN_USER_TEMP_DIR` and
   `PATH=/usr/bin:/bin`; stage two clears anything else, checks that its checkout is on a clean `main`, reads the
   keychain account from `~/.claude/install.conf` (a plain name only), `cd`s into `/var/empty` (root-owned and empty),
   reads the token and execs the server in `bin/` with a fixed `--tools` list. Without a token it refuses to start, so the server's browser OAuth
   login never opens. The server's `--lockdown-mode` is off on purpose (2026-11-04): it filters content from users
   without push access on public repos, which hid the reviewer App's posts there. What that costs is under Residuals.
   - `--clean-env` only says "stage one already ran". A caller can pass it to skip stage one, but stage two still
     clears every variable except `HOME`, `TMPDIR` and `PATH`; those three then come from the caller, so a same-user
     process could point `HOME` or `TMPDIR` elsewhere. Same-user processes are already outside the fence (see
     Residuals).
   - The server reads every `GITHUB_*` variable (viper `SetEnvPrefix("github")` + `AutomaticEnv` in
     `cmd/github-mcp-server/main.go`), including `GITHUB_HOST` (where the token is sent), `GITHUB_TOOLS`,
     `GITHUB_TOOLSETS`, `GITHUB_EXCLUDE_TOOLS`, `GITHUB_INSIDERS` and `GITHUB_LOG_FILE`, and `GITHUB_MCP_<KEY>` to
     override tool descriptions. Claude Code passes its environment to the server, and a project's settings can set
     it.
   - It loads `github-mcp-server-config.json` (tool-description overrides) from its working directory
     (`pkg/translations/translations.go`). Started in a checkout, a planted file would put text into every session.
3. **`--tools`:** only the 26 tools below exist. Everything else is absent from the server. The per-field issue tools
   (`create_issue`, `update_issue_state` and the rest) sit behind the server's `issues_granular` feature flag, so
   `--tools` cannot expose them; the bundled `issue_write` is used instead.
4. **Permission rules** (the `safe-permissions.json` template): reads allowed, `actions_run_trigger` on ask, the
   guard-decided writes on no list, the rest denied by name as a second layer. Every one of them keys on the server name `github` (allow rules can't glob the
   server), so the template also
   denies `claude mcp add`, `add-json`, `add-from-claude-desktop` and `remove` (`list` stays usable) and edits to
   `~/.claude.json`, asks on edits to any `.mcp.json`, and enforces `enableAllProjectMcpServers: false`;
   registering the launcher under another name would bypass every rule. These name-keyed denies are defence in depth,
   not a fence: Residuals lists the routes they miss. Bash denies on `security` and `gh` (which covers `gh auth token`;
   `gh` also has the gh-block hook) are defence in depth only too (a full path or another program gets past them). `Bash(security:*)` also blocks `security`'s
   codesign and certificate subcommands; nothing in the toolkit uses them, and you run them in your own terminal.
   - GitHub's hosted server (`https://api.githubcopilot.com/mcp/`, OAuth, every toolset including merge and push)
     ships in the official `github` plugin, and a plugin your organization syncs (such as `engineering`) can carry
     it too. The template blocks it by URL in `deniedMcpServers` ("nothing overrides a denylist match"), and denies
     the plugin copies' tool names (`mcp__plugin_engineering_github`, `mcp__plugin_github_github`) as a second
     layer. You also remove it at the source (see Install).
5. **Guard hook:** v2 bundles reads and writes behind a `method` argument, which name rules can't split. Its matcher
   is `^mcp__github__.*$`, every tool of the `github` server; other servers are not judged. The hook:
   - on `github`, denies any tool it doesn't know (an upgrade that adds tools stays shut until reviewed);
   - limits every non-read tool to the write repos: every repo of the owners in the `github_write_owners` install
     setting, future ones included (an owner wildcard). The repo name must be a plain GitHub name (letters, digits,
     `.`, `_`, `-`; not empty, not only dots, 100 characters at most); any other owner is denied.
     The setting is read from `~/.claude/install.conf` (written by the person) on every call. Its value is plain
     lowercase owner names, or exactly `*`: any owner whose name is a plain GitHub name (1 to 39 letters, digits and
     `-`, not starting with `-`). With `*` the token's reach is the only owner limit: a draft PR, a comment, a PR
     title or body edit (or marking a PR ready), an issue or label create or update and a sub-issue add go through
     without a prompt in any repo the token can write or comment on, your own orgs, client orgs and a stranger's
     public repo included, and text an agent posts there is not shown to you first. Every ask below stays.
     Any other value (`all` is an owner named all) or a second `github_write_owners` line leaves no owner, so every
     write is denied and `status` reads the file STALE. The template denies Edit and Write on that file and asks on any shell
     command that names it; a shell write is not an Edit (see Residuals). Listing an owner widens what an agent can open a PR in, comment on or re-run: a new repo under a write owner, private
     ones included, is covered from its first day. Merge, repo settings and rulesets stay denied (they are not
     exposed);
   - lets `actions_run_trigger` through only for re-run, re-run failed jobs, cancel and dispatch (`run_workflow`), each
     as an ask with a warning (re-runs and cancels can redeploy, see Residuals; a dispatch shows the workflow, ref and
     inputs); log deletion is denied. The v1 `run_workflow` tool name stays denied;
   - lets `update_pull_request` through only when it sets `title`, `body` or `draft` (a retitle or a description fix): any other key (`state`, which closes or reopens, `base`, `reviewers`,
     `maintainer_can_modify`) is denied, as are a missing or non-numeric `pullNumber`, a call that
     sets none of the three, and values of the wrong type. The
     reason shows the new title and body (up to 600 characters each; when cut, the first and last 300 and the full
     size) and warns when `draft` goes to false, which marks the PR ready and starts the automatic paid review (allowed:
     the guard cannot see CI, so the claude-review-loop skill holds the agent to green checks first).
     Merge, closing and re-basing stay with you;
   - lets `issue_write` (`create`, `update`) through in the write repos, with only the arguments the guard
     knows (v2.4.1 added `status`, which is refused) and values of the right type. A state change asks: it closes or reopens an issue, and the same call closes or
     reopens a PR, which `update_pull_request` denies. Assignees ask too (assigning Copilot starts a paid
     coding-agent run), and so do `state_reason` and `duplicate_of`, a parent on an `update` (it can move the
     issue), and `@claude` in the title or body. A named parent repo (`parent_owner`/`parent_repo`) must be a write
     repo. The ask shows the fields it sets, cut like
     `update_pull_request`'s. v2.4.1 has no issue delete or transfer;
   - lets `sub_issue_write` add and reorder sub-issues, and asks on `remove` and on `replace_parent: true` (a move
     away from the current parent, which can sit in another repo);
   - lets `label_write` create and update labels (a rename included), and asks on `delete`, which strips the label
     from every issue and PR;
   - judges `projects_write` by the Project, which belongs to an owner, not to a repo. The Project's `owner` must be a
     write owner, and any `item_owner`/`item_repo` (top level or in a bulk `items` list) a write repo; otherwise it
     denies. Adding or updating one item and posting a status update are allowed in the Projects of the
     `github_projects` install setting (`<owner>/<number>` entries, space-separated, read from `~/.claude/install.conf`
     on every call like the owners; an entry counts only while its owner is a write owner, any owner name under `*`;
     add the line to `install.conf` yourself). A Project not
     listed, a bulk update (`update_project_items`, the only method that takes an `items` list, each entry an item
     reference; the server caps it at 50), item and view deletes, view and iteration-field changes,
     creating a Project and `@claude` in the text ask. A missing or invalid setting lists no Project, so every Project
     write asks;
   - denies, on all four, an argument it does not know, a method it does not know and a value of the wrong type, so
     a server upgrade that adds one stays shut until reviewed;
   - returns ask for every write it lets through except those above, so the prompt doesn't depend on the name-keyed ask
     rules (a hook ask prompts in auto mode too), and adds a cost warning when a comment mentions `@claude` (a paid
     review run);
   - returns allow for `create_pull_request`, `add_issue_comment`,
     `add_reply_to_pull_request_comment` and `update_pull_request` in the write-owner repos (they were most of the waiting prompts,
     and no agent route merges). A comment, title or body that mentions `@claude` and a body that is
     not text stay ask, and so does a `create_pull_request` that is not a draft; `update_pull_request` with
     `draft: false` (mark ready) is allowed. The template lists the four names nowhere: an ask rule would outrank the
     hook's allow, and an allow rule would pass them unchecked when the hook is missing. The template merge only
     adds, so ask entries for them already in your settings stay until you remove them by hand. The same goes for
     the four issue and Project writes, and for the `issue_write`, `sub_issue_write` and `label_write` denies that
     earlier templates carried: a live deny outranks the hook's allow, so those tools stay denied until you remove
     the three entries from `permissions.deny` in `~/.claude/settings.json`.

   Reads pass with no decision. Every write other than those eight is ask or deny. It fails closed on what it handles, but if the hook is
   missing, crashes or times out, Claude Code goes ahead without it: reads stay allowed, the eight writes fall back to
   the default prompt (in auto mode the classifier may decide it, since no ask rule forces it), and the other write
   tools to their ask rules, so a dispatch asks either way, without the warning text. For `update_pull_request` and
   the four issue and Project writes the fallback is wide: the template does not deny the names, and a name rule
   can't split arguments, so without the hook each is an unrestricted ask (any owner; `state`, `base` and `reviewers`
   included, and any method, deletes and bulk updates among them). Read the keys in the prompt, and keep the hook
   healthy (`ghm-status`).

| Rule | Tools (`mcp__github__<name>`) |
|---|---|
| allow | `get_me`, `pull_request_read`, `list_pull_requests`, `search_pull_requests`, `issue_read`, `list_issues`, `search_issues`, `get_file_contents`, `get_commit`, `list_commits`, `list_branches`, `actions_get`, `actions_list`, `get_job_logs`, `list_label`, `projects_list`, `projects_get` |
| none in the template; hook allow on the `github` server | `create_pull_request`, `add_issue_comment`, `add_reply_to_pull_request_comment`, `update_pull_request` (title, body and draft only), `issue_write`, `sub_issue_write`, `label_write`, in repos of the write owners only; `projects_write` in Projects of `github_projects` only. Ask when a comment, title or body mentions `@claude`, on `create_pull_request` unless `draft` is true, on an issue state change or assignees, on a sub-issue removed or moved, on a label deletion, and on a Project bulk update, delete, view or field change or new Project, or a Project not listed |
| ask | `actions_run_trigger` (re-run, re-run failed, cancel, dispatch), in repos of the write owners only (hook) |
| deny | `merge_pull_request`, `push_files`, `create_or_update_file`, `delete_file`, `create_branch`, `fork_repository`, `create_repository`, `delete_repository`, `update_issue_comment`, `update_pull_request_branch`, `pull_request_review_write`, `add_comment_to_pending_review`, `create_repository_ruleset`, `custom_properties_write`; `actions_run_trigger` log deletion, and unknown methods and arguments of the four issue and Project writes (hook) |

v2.4.1 has no tool for Actions variables or secret names; its `secret_protection` toolset is secret-scanning alerts.

## Install (you, in your own terminal)

`/setup-toolkit` fills in these commands and pastes them as one block; this section is their one home. Every command
runs in your own terminal, in this order, and the Keychain store comes last: a command that prompts for the token
must not have anything pasted after it. `<checkout>` is the checkout `/setup-toolkit` links from; `bin/` is not
tracked, and there is no `sudo`.

Download, verify the checksum and the build attestation, and put the binary in the live checkout's `bin/` folder. It
needs `gh` installed and logged in; the subshell keeps your terminal in its folder:

```
gh auth status >/dev/null && ( D=$(mktemp -d) && cd "$D" && gh release download v2.4.1 -R github/github-mcp-server -p github-mcp-server_Darwin_arm64.tar.gz -p github-mcp-server_2.4.1_checksums.txt && shasum -a 256 -c --ignore-missing github-mcp-server_2.4.1_checksums.txt && gh attestation verify github-mcp-server_Darwin_arm64.tar.gz -R github/github-mcp-server && tar -xzf github-mcp-server_Darwin_arm64.tar.gz github-mcp-server && install -d -m 0755 <checkout>/tools/github-mcp/bin && install -m 0755 github-mcp-server <checkout>/tools/github-mcp/bin/github-mcp-server && <checkout>/tools/github-mcp/bin/github-mcp-server --version )
```

Check it against the committed pin, which names this tag:

```
(cd <checkout>/tools/github-mcp/bin && shasum -a 256 -c ../server.sha256)
```

The pin changes only with an upgrade (see Upgrades): then record the new hash in a `/tmp` clone through a PR like any
other change, with the file name `github-mcp-server` as the second column, in the same PR that changes the tag. Until
the pin and the binary agree, the launcher refuses to start.

```
shasum -a 256 <checkout>/tools/github-mcp/bin/github-mcp-server
```

The launcher and the guard need nothing more: they are in the checkout. Run `bash tools/github-mcp/test-guard.sh` in your `/tmp` clone before you
merge; after the merge, `git -C <checkout> pull --ff-only` is the install. `ghm-status` shows, without changing
anything, whether the checkout is on a clean `main` with `HEAD` on `origin/main`, the binary matches the pin, and the server and
the guard hook point at the checkout.

Wire it: merge the template's rules, the guard's hook entry (its path is filled in from the checkout),
`deniedMcpServers` and `enableAllProjectMcpServers` into `~/.claude/settings.json` (`/setup-toolkit`). Then register the
server for every session (agents may not run `claude mcp add`):

```
claude mcp add --scope user github -- <checkout>/tools/github-mcp/launch
```

If `claude mcp list` already shows a `github` server in another scope, remove that one first (for a local one,
`claude mcp remove --scope local github`), so one name doesn't point at two scopes. Never approve a project `.mcp.json` server named
`github`: a project server outranks the user one, and it would inherit the read allow rules.

Token: create a classic PAT at github.com/settings/tokens/new (scopes `repo` and `project`, nothing else; 180 days) and
leave the page open. Copy it only when the next command prompts, since copying anything else would replace it. The
command asks for the token at a hidden prompt, and nothing but you handles it; `-U` replaces an existing item, so it
is also the rotation step:

```
security add-generic-password -U -s mcp-github -a <keychain-account> -w
```

Remove the hosted GitHub server at its sources: `/plugin uninstall github@claude-plugins-official`, and if your
organization syncs a plugin that carries the GitHub connector, ask its admin to drop the connector there.

Then check in a new session: `/mcp` lists the `github` server with exactly the 26 tools above, and
`claude mcp list` shows no `plugin:*:github`. That passes after the uninstall alone, so prove the URL block
separately from a new empty folder (the probe is local scope, so it stays in that folder): add a probe server,
check that `claude mcp list` shows it blocked, then remove it:

```
cd "$(mktemp -d)"
claude mcp add --transport http copilot-probe https://api.githubcopilot.com/mcp/
claude mcp list
claude mcp remove copilot-probe
```

If the probe is not shown as blocked, remove it, never authenticate it (its OAuth grant would merge and push), and
stop the rollout until the denylist is fixed.

## Upgrades

Nothing upgrades the pinned binary on its own. `.github/workflows/github-mcp-pin-check.yml` runs every Monday
and compares the version pinned in the first paragraph above with the latest release and with the reviewed
advisories on `github.com/github/github-mcp-server` that affect it. When the pin is behind or an advisory applies,
it opens one issue, `github-mcp-server pin is out of date` (or updates it), and closes it once the pin is
current. The workflow reads the `pinned at **vX.Y.Z**` text in the first paragraph, so an upgrade PR updates it too;
if that text is missing or the GitHub API fails, the run fails, so a change shows as a red run, not as silence.

An upgrade repeats the download with the new tag and records the new hash in `server.sha256` in the same PR, after
re-reading the tool snapshots
(`pkg/github/__toolsnaps__/*.snap`) for renamed tools, new `method` values and new arguments (above all on
`create_pull_request`, `add_issue_comment` and `add_reply_to_pull_request_comment`, whose arguments the guard does not
list). A renamed tool, a new `method` value or a new argument on those three needs a `launch` and `guard.sh` change in the same PR, then the merge and the pull; the new binary goes into `bin/`
(Install). Until the pin and the binary agree, the launcher refuses to start.

## Token rotation

The token expires 180 days after creation. Create the new classic PAT and store it with the Token step of Install (the
same scopes, the same command), then restart the sessions that use the server, check one read, and revoke the old token on GitHub.

To add a scope to the current token instead (`project` on a token made with `repo` only), edit the token on
GitHub's token settings page: the token's value does not change, so the Keychain item stays as it is. Restart the
sessions that use the server afterwards.

A 401 or "Bad credentials" means the token expired or was revoked: sessions stop and tell you
(`rules/security.md`), with no `gh` fallback.

## Same-user credentials

Agents run as your user, so a Bash command can use any GitHub credential that user holds, outside the guard and the
permission rules: the `mcp-github` Keychain item, a `gh` login, a stored HTTPS password, SSH keys. The launcher must
run as you, so no file ownership changes that. The template's `Bash(*mcp-github*)` deny and the gh-block hook are
tripwires on the normal routes, not a fence. Check which of these your machine holds, and remove or narrow the ones
you don't need (fewer scopes on the `gh` login, a passphrase on SSH keys).

## Residuals

- The token's `repo` scope covers every repo you can reach; the guard limits writes, not reads, so a session can
  read any of those repos without a prompt. Its `project` scope covers every Project you own and every organization
  Project you can reach: the guard limits Project writes to the write owners (and, without a prompt, to the listed
  Projects), but `projects_list` and `projects_get` read all of them.
- Lockdown mode is off (2026-11-04): issue, PR, comment, label and Project item text by any GitHub user on a public
  repo, the owner's own public repos included, reaches the agent unfiltered through the allowed reads
  (`pull_request_read`, `issue_read`, `list_issues`, `search_*`, `list_label`, `projects_*`). That is a
  prompt-injection route toward the hook-allowed writes in write-owner repos: comments and PRs, and now issues,
  labels, sub-issues and items of the listed Projects, all without a prompt. What asks stays asking (a close or
  reopen, assignees, `@claude`, a sub-issue removed or moved, a label deletion, a Project bulk update or delete);
  what an injected agent can do silently is noise: new or edited issues and labels, items added or updated. Under
  `github_write_owners=*` the route reaches every repo the token can write or comment on, a stranger's public repo
  included.
- `projects_write` can delete Project items and views and update up to 50 items in one call. The guard asks on those;
  without the hook they fall back to the default prompt.
- Some targets can't be traced to a repo by the guard: a sub-issue is named by its global id (`sub_issue_id`), and a
  Project item by `item_id` (or `node_id` in a bulk update). An allowed `sub_issue_write add` can attach an issue from
  any repo you can write to, outside the write owners included, and adding an item by id can put such an issue on a
  listed Project: that issue gets a parent link or a Project membership and a timeline event.
- Any same-user process can read the keychain item, or the running server's environment, and call the API outside
  every rule. The Bash denies are defence in depth only.
- A draft PR changing `.github/**` gets no prompt: `create_pull_request` of a draft is a hook allow in the write-owner repos. A
  same-repo PR runs its own copy of a changed workflow when it is opened, so merge staying with you does not cover
  it; a branch push already allows the same for `on: push` workflows.
- Text in a PR or issue title, body or comment, a label and a Project status update leaves the machine without a prompt: a secret an agent pastes there is not seen first (the output-redaction hook filters tool output, not this input; the secret detector does not match `mcp__github__*`).
- `update_pull_request` can edit the title and body of a PR you already reviewed, and of other people's PRs in the write repos, and the squash merge takes its commit record from them.
- It can also set `draft` on any PR in the write repos, not only the agent's own: the guard makes no API call, so it
  cannot see the author. A loop that toggles draft could start the paid review again; the toolkit's review kit reviews a
  PR once (later runs skip it) with one waiting run per PR, which bounds the cost there, but another review setup is not
  bounded.
- The audit logger records the first short string argument of each github call, which can be a short comment body.
- Only the server registered as `github` is guarded: a launcher or plugin server under any other name gets no repo
  or method check, only the default MCP prompt. Known routes the template doesn't close: `claude --mcp-config <file>`, a plugin that ships an MCP server, a
  project `settings.local.json` that sets `enableAllProjectMcpServers: true` (it outranks user settings), and a Bash
  write to `~/.claude.json` or a `.mcp.json` (Bash redirects aren't Edit or Write calls). Each needs the token,
  which the launcher reads and any same-user process can read too (above).
- Two interactions are unverified: whether the plugin servers' settings deny still
  wins over the guard's ask (the URL block is the main layer there), and whether a hook ask still prompts in a
  `bypassPermissions` session. Don't use bypass mode for GitHub work: there, the guard's asks could run
  unprompted too (an `@claude` comment or a non-draft `create_pull_request`, each of which starts a paid review).
- The launcher, the guard and the setting files they read are ordinary files of your user (the root-owned copies were
  retired). The template denies Edit on
  `~/.claude/install.conf` and on the `~/.claude` link paths. The live checkout itself is
  protected by `hooks/protected-paths-guard.sh` and its `.protected-checkout` marker (ADR 0017), which denies file-tool,
  git MCP and simple Bash writes there. It reads no script or interpreter program, and a write to `install.conf` that
  does not name it literally gets past the Edit denies. A
  change takes effect on the next github call (the guard) or the next MCP start (the launcher).
- The reviewed-code check lives inside the files it checks, so it holds back accidents and partial edits, not a
  hijacked agent: a shell write that deletes the check from `guard.sh` or `launch` runs with no check at all. Against
  that, the clone rule in `CLAUDE.md` is the only layer. Within its reach the check switches the guard and the
  launcher off while the checkout is on another branch, differs from `HEAD` in a tracked file or holds a commit
  `origin/main` lacks, and it runs git so that nothing in `.git/config` (a filter, an fsmonitor, a work tree, replace
  refs, a pager, a promisor remote's lazy fetch or any transport) runs or redirects it. It cannot tell a merged commit
  from a forged one: `git update-ref refs/remotes/origin/main HEAD`, or one text write of that ref file, makes
  `origin/main` agree, and a shell write into `.git/objects` can rewrite a commit in place. The protected-paths hook
  (ADR 0017), which covers `.git/` of a marked checkout, is what holds the text-write route. Before it, an Edit deny
  on `.git/**` held it: tested on Claude Code 2.1.319 (2026-11-06), the Edit tool was refused for the exact path, a
  mixed-case spelling (`.GIT/config` on a case-insensitive volume) and a path through a symlink to the real folder.
  A shell write outside the hook's simple forms is not stopped either way. The worst realistic case is a leaked GitHub token (writes stay denied by tool name), and it needs a
  hijacked agent.
- A check-then-run gap remains: the launcher verifies the binary's hash and then runs it, so a swap in between is not
  caught. The environment is also a lever: a changed `HOME` moves where `install.conf` and the git config are read
  from, and the guard runs inside the session's own environment. Neither is closed without root ownership; the
  hash pin and the scrubbed environment are what remain.
- Re-run and cancel are allowed on ask in every write repo. Where a workflow deploys on manual runs, re-running an
  old run can put that run's branch back on production, and cancelling a deploy can stop it halfway. The prompt
  says so.
- Every repo of a write owner is a write repo, including one that holds personal data or infrastructure config: a
  PR, comment or re-run there is one approved prompt away. Keep such repos under an owner that is not in
  `github_write_owners`. Under `*` no owner is unlisted, so the token's reach is the only fence: to keep a repo safe,
  use an owner list instead of `*`, or a token that cannot reach it.

## Sessions

User scope loads the server in every session on the machine.

| Session type | Covered by | Gap |
|---|---|---|
| Interactive sessions: CLI, VS Code, Desktop | `~/.claude/settings.json` rules and the guard | none new |
| Subagents | the parent's tools and rules | none |
| Background sessions (`claude --bg`) | the same user settings and the guard (user hooks still load) | none new |
| A session started with its own settings file (`--settings`) | the user rules and hooks, plus what its file adds | to keep it off GitHub, deny the `github` server and the plugin servers in that file; a renamed server gets only the default MCP prompt |
| Headless `claude -p` | an ask is refused, not prompted | none |
| `bypassPermissions` | the guard, if its ask still prompts there | unverified (Residuals) |
| `--strict-mcp-config` | doesn't load the server | none |
| A machine without the launcher or token (a CI runner, another computer) | nothing to cover | none |

Each session runs its own server process, which holds the token in its environment, and all of them share the
token's 5,000 requests an hour.

**Context cost:** tool search is on by default, so a session starts with the 26 tool names and the server's
instructions (about 150 words); a tool's schema loads only when it is called. Don't set `alwaysLoad`, and leave
`ENABLE_TOOL_SEARCH` unset.
