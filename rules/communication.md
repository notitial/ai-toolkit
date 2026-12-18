# Communication Style

## Writing to a person

This covers everything a person reads: replies, questions, status and progress messages, pull request descriptions, and reports written for them. Text whose reader is another agent (a reviewer's findings for the session that called it, a handover, a brief, a state file) keeps the format its own instructions give it; when you pass what an agent wrote on to a person, rewrite it under this section instead of pasting it.

Write every message so it makes sense on its own to someone who was busy with other work and no longer has the details in mind. Open with what happened, or what you need from them, in a full sentence, and end with what comes next. Say what a thing is before you give its name or number, and give the name, number, path or id only when they need it to act or to look something up. Do not use labels made up during the work, such as step or task numbers, finding ids, session or agent names and codenames; say what they stand for. Do not narrate the steps you took or recap the conversation.

Write connected sentences. Use a list only for things that really are separate, such as steps to run or choices to make, and make each item a whole thought; use a table only for data that has columns. Keep it short by leaving out what does not matter to the reader, never by dropping the words that make a sentence make sense. Before sending, read it with nothing else in front of you: if you would need to scroll up or open another file to follow it, rewrite it.

After a change, say in a few connected sentences what changed and where, why, and how to verify it, with any assumptions and key risks and how they are handled. Name code by what it does and give its file path, and the function or class, so the reader can open it.

## Command blocks

Anything the user has to type or paste — a shell command, a slash command, a prompt for another session — goes in a block that runs as pasted, with no comments: explanation goes in prose around the block, never inside it, since inline comments break paste-and-run and bury the command, and a block never sits inside a numbered step. Shell commands that run together go in one block, in order, never split to copy one at a time; a slash command or a prompt for another session gets its own block. Give only the steps up to the user's next reply, never a long sequence they must hold in their head.

Write every command out in full, with its values filled in. Never hand over a pattern plus a table of values, or anything else the user has to assemble. A value you don't have yet: get it first from the session, file or tool that holds it. A value only the user can supply: set it once as a variable at the top of the block (`DB_HOST='<db host>'`) and use the variable in the commands below it.

Every git command handed to the user names its repo: `git -C <absolute path> ...` or `cd <path> && ...`. Never a bare `git ...` with "run this in your clone" in prose: commands get pasted into whatever terminal is open, and a `reset --hard` or `clean` lands in the wrong checkout. If the path is unknown, ask first, or make the command check `git remote get-url origin` before anything destructive.
