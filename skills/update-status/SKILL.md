---
name: update-status
description: JB Flow's Status button as a slash command. Writes the short status report (Goal, Done, Next, Blocked, Progress) the button asks for, covering child threads and updating the status board when the thread has them. Use when the user types /update-status or asks for the Status preset. (Claude Code keeps /status for its own command, so this skill has the button's longer name.)
---

# /update-status

JB Flow's Status button sends a prompt into the thread. This skill does the same
from the composer. The prompt is not copied here: JB Flow builds it, with the
user's own prompt from Settings → JB Flow and what it knows about this thread
(child threads, status board, context clears).

1. Run `bb jb-flow preset status --self`.
2. Its output is the user's request for this turn, exactly as the button would
   have sent it. Follow it as written, and nothing else from this skill.

Text the user typed after `/update-status` adds to that request. If the command fails
(JB Flow is off, or too old to have `preset`), say so in one line and stop;
don't write an answer from your own idea of what the button asks.
