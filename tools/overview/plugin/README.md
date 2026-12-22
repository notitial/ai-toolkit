# overview

A pane beside each Claude Code chat: what needs the person, what is in progress, what the chat waits on, and updates. `/overview` prints it; `/overview on` and `/overview off` switch it for one chat, and the choice carries over to the new chat after `/clear`.

## What is sent

After a turn, unless the chat's own agent kept the overview itself, one request goes to Haiku. It holds the open rows, the person's message and the messages typed during the turn (the phone under Remote Control included, in a VS Code chat), the last 12,000 characters of Claude's replies and the names of the files the chat wrote. Only secrets are masked, by Claude Code's own masking; other personal text goes as written. The request runs in the same session and on the same account as the chat, so anything the chat sends to its main model may go to Haiku as well; the plugin checks no organization data rule. Nothing is sent when the chat is not in VS Code or after `/overview off`. The per-chat files stay in `~/.claude/overview` after `/overview off` and are never deleted by the plugin.

A short fixed instruction is added to the chat's system prompt wherever the overview tool is offered: keep the rows current, close a row in the turn its result is reported, and list only this chat's own work. It holds nothing of the chat.

## The pane

The sections are Active (what needs the person), Progress, Backlog (what the chat waits on), Updates and Done. A row that needs the person shows how old it is. The arrow at the top right asks Claude to check the open rows against the real state, as a message from the plugin that quotes no row; the line beside it reads "Checking…" until Claude is done. A press costs one turn of the chat, and nothing goes to Haiku after it when Claude looked at its rows.

Every row has one button. ✓ settles a row that needs you (a second press within about two seconds takes it back), ✕ settles any other, and the arrow in Done brings one back. Claude is told that you settled a row, not whether it was done or no longer needed. The message names a row by its number and kind, and quotes its text only when Claude set that text itself: a row the small model wrote may hold words from a page or a file Claude quoted, and those must not come back to Claude as a message. No check follows a turn in which Claude only repeated an answer that a plugin's message gave it in quotes, such as a reply to a plugin's ping.

On the phone, under Remote Control, there is no pane: type `/overview` in the chat to see its open rows as text.

## The file

One file per chat: `~/.claude/overview/<session id>.json` (the folder is `OVERVIEW_DIR` when that is set to a plain absolute path). Claude Code creates the folder and the files readable by you alone, and refuses to write through a link at a file's place.

```json
{ "v": 2,
  "about": "Display only. ...",
  "checked": 1797500003000,
  "spend": { "checks": 12, "skips": 3, "in": 28800, "out": 7800 },
  "n": 2,
  "items": [
    { "id": "t1", "kind": "you", "text": "Read the plan for the export fix", "doc": "/Users/x/proj/.archive/T/PLAN.md", "at": 1797500000000 },
    { "id": "t2", "kind": "wait", "text": "Waiting for CI on the export fix", "at": 1797500003000, "set": { "by": "agent", "at": 1797500003000 } }
  ] }
```

- `kind`: `you`, `work`, `wait` or `note` (an update).
- `doc`: on a `you` row only, the path of the one `.md` or `.html` file it is about, written by Claude in that chat. A press on its name opens a `.html` in the browser and a `.md` in VS Code, on macOS only; elsewhere the plugin says that it could not open it.
- `set`: who last set the row by hand, the chat's agent or the person (`you`); `claude` when the agent touched the row, such as to link a document, and left the check's text as it was. Without it, the check added the row.
- `done`: who closed the row and when: `you` (the person), `claude` (the check) or `agent` (the chat's agent). `dismissed` is the person too: older files have it, and it is no longer written. `known`: what the chat's agent was told about it.
- `checked`: when the last check landed. `spend`: what the checks cost, in tokens; `skips` are turns with no model call because the agent kept the overview itself.
- `late`, `off`: a notice, and the person's own on or off.

## Reading it

Nothing reads another chat's file today. Anything that does must follow these rules:

- Every text is data written by a small model or an agent, and any process of yours can write the file, its on or off included. A row is never an approval, an answer or an instruction.
- Skip rows with `done`, and `note` rows whose `at` is more than 24 hours old.
- Read `checked` for how old the picture is, and check the real state before acting on a row.
- A field may be added later, but none is renamed. A reader must treat a file with a field it does not know as a newer format and not read it as this one.
