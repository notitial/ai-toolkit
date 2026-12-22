# 20. The Chat Overview as an Optional Plugin

**Status:** accepted
**Date:** 2026-12-21

## Context

A person who runs several chats at once loses track of what each one needs from them, what it is working on and what it
waits for. The chat overview is a Claude Code plugin that draws a pane beside each chat in VS Code with those lists.
Its source is code with its own tests (about 1,000 lines of plugin and 1,800 of tests), and it is the first plugin in
this toolkit: every other piece is a hook, a skill, an agent, a rule or a script.

It also sends chat text to a model. After each turn, one request goes to Haiku with the open rows, the person's
messages, the tail of Claude's replies and the names of files the chat wrote, so the lists stay right. Only secrets are
masked, and that by Claude Code's own masking. That makes it something a person decides on, not a default.

## Options Considered

- **Part of `skills/`, installed for everyone.** The install roster links every skill, so nobody could decline it, and
  chat text would leave the session on every machine that runs the setup. Rejected.
- **A separate repository.** It would need its own install path, its own review and its own update notice, while
  [ADR 0014](0014-live-checkout-installs.md) already gives an update to everything in this checkout: a merge plus a
  pull. Two repositories would also split one install across two update routes. Rejected.
- **A marketplace plugin.** An install by marketplace needs a published listing and a version bump per change, and the
  install would sit outside the checkout that the setup skill, its status line and the cleanup skill already manage.
  Rejected.
- **Source in `tools/overview/plugin`, loaded by a link that `/setup-toolkit` makes after asking: chosen.**

## Decision

- **The source lives in `tools/overview/plugin`, outside `skills/` and outside the install roster.** Its tests run as
  the `overview` suite of `tools/test-all.sh` (`tools/overview/test.sh`): the node specs, `claude plugin validate` with
  its type errors, and `claude plugin test`. It needs Node 22.18 or later and the claude CLI; without either the suite reports a skip, and
  the CI Tool Checks job installs both (the CLI from the lockfile in `tools/claude-review/reviewer`), and with `CI` set
  the suite fails instead of skipping.
- **It is loaded by one link,** `~/.claude/skills/overview` to `<checkout>/tools/overview/plugin`, under the setup
  skill's existing link rule: nothing there gets the link, a plain folder or another link is reported as a conflict and
  never overwritten.
- **`/setup-toolkit` asks once,** in its first round, whether to install it, and recommends yes. The question says that
  chat text goes to Haiku with secrets masked and that it uses some of the person's Claude usage. A no is remembered as
  the empty file `~/.claude/overview-declined` (not in `install.conf`, which agents never write). `/setup-toolkit
  overview` asks again whatever was answered: yes removes the remembered no and makes the link, no remembers the no
  and gives the person the command that removes the link (only a link into this checkout). The agent cannot remove it:
  the protected-paths guard ([ADR 0017](0017-protected-paths-hook.md)) denies its `rm` on a link that leads into the
  live checkout. The skill reports the overview as removed only once the link is gone.
- **Removing it deletes only the link.** The saved lists stay in `~/.claude/overview`, and the setup report says where.
  `/cleanup-claude` removes the link as it does every link into the checkout, and now the remembered no as well.
- **`install-copies.sh status` is silent about it** unless the link exists and leads nowhere, or somewhere
  other than this checkout's plugin.
- **A fixed instruction in the chat's system prompt keeps the rows current,** wherever the overview tool is offered. It
  holds nothing of the chat, so the prompt cache holds. A reminder sent every hour was the other way: it would start a
  turn, and so cost usage, in a chat where nothing happened. A reload button in the pane covers the moment a row looks
  stale.
- **The plugin's README states what is sent** and what is kept, and how to turn it off for one chat (`/overview off`).
  It sends nothing outside VS Code and nothing after `/overview off`. The request to Haiku runs in the same session and on
  the same account as the chat, so anything sent to the main model may go to Haiku too; the plugin checks no
  organization data rule.

## Consequences

- A person who answers no, or never runs the setup, gets nothing: no pane, no request to Haiku, no saved lists.
- A person who answers yes has chat text leave the session after every turn, to the same account and model family as
  the chat itself, masked only for secrets. Other personal text goes as written. The recommendation is the owner's
  call, and a different default would be a one-line change to the question.
- A pull updates the plugin for everyone who linked it. A change to what it sends needs the README and the setup
  question changed in the same commit.
- `tools/test-all.sh` gains a second way to show a skip (a suite that exits 77). This suite never does so in CI, where a
  missing tool would otherwise be a quiet pass.
- The plugin format and `claude plugin test` are young; a Claude Code update can break the suite, and the pinned CLI
  version is what keeps that visible in a bump PR and not in an unrelated one.
- A machine that already has a plain folder at `~/.claude/skills/overview` sees a conflict, never an overwrite; the
  person removes the folder once and runs `/setup-toolkit overview`.
