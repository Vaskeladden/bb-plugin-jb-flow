---
name: donkey
description: JB Flow's Donkey button as a slash command. Explains the real problem in plain words with an example, then asks the decisions to make, as the button asks. Use when the user types /donkey or asks for the Donkey preset.
---

# /donkey

JB Flow's Donkey button sends a prompt into the thread. This skill does the same
from the composer. The prompt is not copied here: JB Flow builds it, with the
user's own prompt from Settings → JB Flow and what it knows about this thread
(child threads, status board, context clears).

1. Run `bb jb-flow preset donkey --self`.
2. Its output is the user's request for this turn, exactly as the button would
   have sent it. Follow it as written, and nothing else from this skill.

Text the user typed after `/donkey` adds to that request. If the command fails
(JB Flow is off, or too old to have `preset`), say so in one line and stop;
don't make up a report of your own.
