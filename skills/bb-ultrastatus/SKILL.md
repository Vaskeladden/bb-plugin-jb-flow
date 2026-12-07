---
name: bb-ultrastatus
description: JB Flow's Ultrastatus button as a slash command. Rebuilds the whole job from the thread and its child threads, checks every claim and publishes the report on the status board, as the button asks. Use when the user types /bb-ultrastatus or asks for the Ultrastatus preset.
---

# /bb-ultrastatus

JB Flow's Ultrastatus button sends a prompt into the thread. This skill does the same
from the composer. The prompt is not copied here: JB Flow builds it, with the
user's own prompt from Settings → JB Flow and what it knows about this thread
(child threads, status board, context clears).

1. Run `bb jb-flow preset ultrastatus --self`.
2. Its output is the user's request for this turn, exactly as the button would
   have sent it. Follow it as written, and nothing else from this skill.

Text the user typed after `/bb-ultrastatus` adds to that request. If the command fails
(JB Flow is off, or too old to have `preset`), say so in one line and stop;
don't write an answer from your own idea of what the button asks.
