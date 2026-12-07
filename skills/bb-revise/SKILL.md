---
name: bb-revise
description: JB Flow's Revise button as a slash command. Has a model of the other family review the plan, then carries on with the revised plan, as the button asks. Use when the user types /bb-revise or asks for the Revise preset.
---

# /bb-revise

JB Flow's Revise button sends a prompt into the thread. This skill does the same
from the composer. The prompt is not copied here: JB Flow sends the user's own Revise prompt
from Settings → JB Flow, or its built-in one with the reviewer chosen for this
thread's agent.

1. Run `bb jb-flow preset revise --self`.
2. Its output is the user's request for this turn, exactly as the button would
   have sent it. Follow it as written, and nothing else from this skill.

Text the user typed after `/bb-revise` adds to that request. If the command fails
(JB Flow is off, or too old to have `preset`), say so in one line and stop;
don't write an answer from your own idea of what the button asks.
