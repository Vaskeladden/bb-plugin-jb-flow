## What you get

- **Workspaces.** Your own workspace tabs across the top of BB group projects, threads, sections and plugin navigation; All and No workspace keep everything reachable. Move a thread from its context menu or manage membership in settings. Workspaces change what navigation shows, not what plugins run or can access.
- **⌘K palette.** BB's Search threads key opens one search over threads, messages, PRs, workspaces, projects and actions. An empty query shows what needs you, what's running, PRs to act on and recent threads; wide windows preview the selected thread. Tab on any thread lists its actions: reply to a decision, snooze (`tomorrow`, `3d`), move, tag, watch CI or archive. `>`, `#`, `@` and `/` (files) narrow the scope and `is:needs`, `is:running`, `is:autopilot` and `is:ready` filter. Turn it off to give the key back to BB.
- **Catch up.** Go through unread threads one card at a time: the *Catch up* page (with an unread count), ⌥⇧C, ⌘K or the home page. Each card shows what happened since you looked and the live thread with its composer, so you can read and reply in place. → marks read, ← keeps it unread; snooze or archive, with undo. Swipe on touch.
- **Triage thread list.** A replacement sidebar. Every thread is in exactly one state, shown as filter chips with counts: *Running*, *Needs me* (can't continue without you), *Autopilot* (continues without you: CI, a run, someone else) or *Ready* (a green PR to ship, or finished). Below that are numbered lanes (Priority, Active, Waiting for others, Pick up later, Low priority), with a project chip and tags on each row. On a focused row, `1`–`5` moves it to a lane, `s` snoozes, `t` tags, `e` archives and `j`/`k` move up and down.
- **Child threads.** Expand a parent in Triage to see its children as a nested list, with their own status and actions. The parent's badge shows descendant activity even while collapsed. Opening a child reveals its ancestors; filters keep matching children reachable. Drag a thread onto another thread to make it a child, or drag a child out to detach it; bb tells the parents, and jb-flow tells the child on its next turn without waking it. **Update status** in a parent covers its children too: their states and last reports go into the request, so one report steers them all. **Ultrastatus** is the thorough version: the agent reads every child, checks each claim against its source and shows the whole job as a matrix of what is done and what is left.
- **Waiting for others fills itself.** A thread whose agent says it is waiting on a person, or whose open PRs all wait on a reviewer, goes there and comes back to Active when its next turn no longer waits on anyone.
- **Snooze.** A clock button, `bb jb-flow snooze`, or the `snooze_thread` agent tool hides a thread until `2h`, `tomorrow`, `mon` or a date. It comes back unread, and an optional note is sent to the agent as its wake-up instruction.
- **New threads land in the right section.** A thread an agent spawns or forks goes to the section of the thread it came from, and an automation's run to the section of the thread that created the automation. A thread you start yourself stays in Unassigned.
- **Home page sections.** *Your move* lists threads that handed the next step to you, oldest first. *Stale threads* lists unfiled threads idle for 7+ days, with archive, keep and snooze in bulk. *Unreleased* lists merged PRs not yet released.
- **PRs without polling.** Every PR a thread opens is linked to it, in any repo, and stacked PRs are shown as a stack. Agents call `wait_for_ci` and end their turn; one shared GitHub read covers every watched PR and run (about one GraphQL point a minute, whatever the number of PRs or checks), and the thread is messaged when the required checks pass, a required check fails (at once, with its log), any check fails while the required ones still run (early failure, with its log; can be switched off per watch), reviews arrive or the PR merges. Below 1,000 points left on the user's GitHub quota it stops reading and says so until the quota resets. `pr_status` gives an agent all of its PRs in one call. `wait_for_run` does the same for one GitHub Actions run, such as a deploy after a merge.
- **Scripts and dev servers.** A side panel lists the checkout's `package.json` scripts. Pinned commands get fallback ports for parallel worktrees.
- **Decision buttons.** When an agent ends with numbered options, they appear as one-click replies above the composer.

## Optional

Each can be switched in the plugin settings:

- A restyled bb interface, a thread monitor with the agent's latest status report, and expanded, resizable plan reviews are on by default. The monitor's **Clear** starts a thread over like `/clear`: the agent forgets the conversation, jb-flow drops its watches and saved report, and later status requests cover only the work since; child threads, code, pull requests and the chat stay.
- Send "continue" after a Claude Code usage limit resets: per thread in the thread monitor, with a default in settings (off).
- Wake threads waiting for a release once a release PR merges and its workflows finish (per-project JSON config).

## Requirements

- BB with Plugin SDK 0.6.54 or later; early 0.46.1 builds need an update for workspace navigation.
- The GitHub CLI (`gh`), logged in with `gh auth login`, for all PR, CI and release features. Repos must be on github.com. The thread list, snooze and digests work without it.
- Installing JB Flow makes the Triage list your sidebar (while Settings → Appearance → Thread list is on Automatic); switch back there at any time. The list offers to create its lane sections on first use.
- Several bb APIs used here are experimental and may change between bb releases.

Source and full documentation: https://github.com/Johannes-Berggren/bb-plugin-jb-flow
