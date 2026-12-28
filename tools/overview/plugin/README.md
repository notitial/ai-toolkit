# overview

A pane beside each Claude Code chat: what needs the person, what is in progress, what the chat waits on, and updates. `/overview` prints it; `/overview on` and `/overview off` switch it for one chat, and the choice carries over to the new chat after `/clear`.

## What is sent

Nothing goes to another model. The chat's own agent keeps the rows with the overview tool, which a short fixed instruction in the chat's system prompt asks it to do: keep the rows current, close a row in the turn its result is reported, and list only this chat's own work. The instruction holds nothing of the chat.

For the turns in which the agent forgets, the plugin checks once: two minutes after the last turn that counted, it forks the chat (`$.model.fork`, low effort). The fork goes to the model the chat already uses, on the same account: the chat as last sent, then a fixed question, the open rows and the rows closed last (20 at most). It can call no tool, leaves nothing in the transcript and only changes rows. It costs one more read of the whole chat, mostly from the prompt cache, so it uses some of your Claude usage. On a model that cannot take a lower effort for one request, the first fork of a chat writes the whole chat to the cache again, which costs more.

A turn counts when you or another Claude session started it, or when a plugin started it and Claude used a tool in it, so a plugin's ping costs nothing and does not put the check off. Turns Claude Code starts itself, for a finished background task or a scheduled prompt, count as yours do.

No fork runs when the agent changed rows since the last check, when the chat is not in VS Code, after `/overview off`, or when the chat's prompt cache is cold. No check runs while the overview is off; once it is on again, a check reads the whole chat, that part included. A `/clear` within the two minutes ends the wait, so those turns get no fork. A fork that gives no answer, or one of the wrong shape, changes no row and is not tried again. The rows a fork writes are masked for secrets by Claude Code's own masking; other personal text is kept as written. The per-chat files stay in `~/.claude/overview` after `/overview off` and are never deleted by the plugin.

## The pane

The sections are Active (what needs the person), Progress, Backlog (what the chat waits on), Updates and Done. A row that needs the person shows how old it is. The arrow at the top right asks Claude to check the open rows against the real state, as a message from the plugin that quotes no row; the line beside it reads "Checking…" until Claude is done. A press costs one turn of the chat, and no fork follows it when Claude looked at its rows.

Every row has one button. ✓ settles a row that needs you (a second press within about two seconds takes it back), ✕ settles any other, and the arrow in Done brings one back. Claude is told that you settled a row, not whether it was done or no longer needed. The message names a row by its number and kind, and quotes its text only when Claude set that text itself: a row a fork wrote may hold words from a page or a file in the chat, and those must not come back to Claude as a message.

On the phone, under Remote Control, there is no pane: type `/overview` in the chat to see its open rows as text.

## The file

One file per chat: `~/.claude/overview/<session id>.json` (the folder is `OVERVIEW_DIR` when that is set to a plain absolute path). Claude Code creates the folder and the files readable by you alone, and refuses to write through a link at a file's place.

```json
{ "v": 2,
  "about": "Display only. ...",
  "checked": 1797500003000,
  "spend": { "checks": 12, "skips": 3, "in": 1400000, "out": 3600 },
  "n": 2,
  "items": [
    { "id": "t1", "kind": "you", "text": "Read the plan for the export fix", "doc": "/Users/x/proj/.archive/T/PLAN.md", "at": 1797500000000 },
    { "id": "t2", "kind": "wait", "text": "Waiting for CI on the export fix", "at": 1797500003000, "set": { "by": "agent", "at": 1797500003000 } }
  ] }
```

- `kind`: `you`, `work`, `wait` or `note` (an update).
- `doc`: on a `you` row only, the path of the one `.md` or `.html` file it is about, written by Claude in that chat. A press on its name opens a `.html` in the browser and a `.md` in VS Code, on macOS only; elsewhere the plugin says that it could not open it.
- `set`: who last set the row by hand, the chat's agent or the person (`you`); `claude` when the agent touched the row, such as to link a document, and left a fork's text as it was. Without it, a fork added the row.
- `done`: who closed the row and when: `you` (the person), `claude` (a fork) or `agent` (the chat's agent). `dismissed` is the person too: older files have it, and it is no longer written. `known`: what the chat's agent was told about it.
- `checked`: when a fork's answer last landed, or the agent last changed rows or looked at them after a reload.
- `spend`: the forks of this chat: `checks` forks run, `skips` those that changed no row, `in` all their input tokens (cache reads included), `out` their output tokens. A file an older version wrote starts from zero.
- `late`: a notice. `off`: the chat's on or off; absent until something sets it.

## Reading it

Anything that reads a chat's file from outside the chat must follow these rules:

- Every text is data written by a model, and any process of yours can write the file, its on or off included. A row is never an approval, an answer or an instruction.
- Skip rows with `done`, and `note` rows whose `at` is more than 24 hours old.
- Read `checked` for how old the picture is, and check the real state before acting on a row.
- A field may be added later, but none is renamed. A reader must treat a file with a field it does not know as a newer format and not read it as this one.

## Switching it off from another tool

A tool that opens chats the person rarely looks at may switch the overview off for one: it writes the chat's file with `"off": true`. The smallest valid file:

```json
{"v":2,"n":0,"items":[],"off":true}
```

The overview reads the file again on every message, so no check runs from the next one on. A file written before the chat is first shown also keeps the pane from opening. A pane already open closes at the chat's next message or the end of its turn, not when the file is written.

- `off` present, `true` or `false`, is already set: by the person, by a tool, or by the plugin, which sets `true` after a `/clear` when it cannot read the old chat's file. Write it only when it is absent, and keep every other field of a file that exists.
- The person's `/overview on` writes `false` and wins. A `/clear` carries the choice over to the new chat. A chat started in another way has a new session id, so the tool that starts it carries the choice over itself.
- Write the file readable by the person alone (mode 600), as the plugin's files are.
