// Change a thread's parent from the sidebar (drag a row onto another row, or
// out of its family) and tell the child.
//
// bb itself tells the old and the new parent ("[bb system] … is now a child of
// this thread"), so jb-flow only tells the child, which bb does not.
//
// The note must never wake an idle child: a new turn spends usage. bb has no
// "show this on the thread's next turn" delivery, so jb-flow keeps the note
// and steers it into the child's next turn as soon as that turn starts
// (`thread.active`). A child that is running right now gets it at once.

import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** What a child should hear about its parent, still undelivered. */
export type FamilyNote = {
  text: string;
  /** The parent the note announces; a note that is no longer true is dropped, not sent. */
  parentId: string | null;
  at: number;
};

type ThreadRef = { id: string; title: string };

const name = (thread: ThreadRef) => `«${thread.title}» (${thread.id})`;

/** What the child hears when it moves from `oldParent` to `newParent` (either may be null). */
export function childNote(oldParent: ThreadRef | null, newParent: ThreadRef | null): string | null {
  const prefix = "Thread family changed in the sidebar:";
  if (newParent && oldParent) return `${prefix} you are now a child thread of ${name(newParent)} instead of ${name(oldParent)}. Report to ${name(newParent)} from now on.`;
  if (newParent) return `${prefix} you are now a child thread of ${name(newParent)}. Report to it from now on.`;
  if (oldParent) return `${prefix} you are no longer a child thread of ${name(oldParent)} and no longer report to it.`;
  return null;
}

/** Would making `parentId` the parent of `threadId` close a loop? `ancestorsOfParent` runs from the parent up. */
export function makesLoop(threadId: string, parentId: string, ancestorsOfParent: readonly string[]): boolean {
  return parentId === threadId || ancestorsOfParent.includes(threadId);
}

export type Reparent = {
  threadId: string;
  parentThreadId: string | null;
  /** Also move the thread to this section (null: none); left out, it stays where it is. */
  sectionId?: string | null;
  via: string;
};

export function createFamilyNotes(
  bb: BbPluginApi,
  deps: {
    /** Record a section change the reparent made, in the plugin's move log. */
    logMove: (threadId: string, from: string | null, to: string | null, via: string) => Promise<void>;
    enabled: () => Promise<boolean>;
  },
) {
  const KV = "familyNotes";
  let lock: Promise<unknown> = Promise.resolve();
  /** One reparent or delivery at a time, so notes can't overtake each other. */
  const locked = <T>(run: () => Promise<T>): Promise<T> => {
    const next = lock.then(run, run);
    lock = next.catch(() => undefined);
    return next;
  };
  const read = async () => (await bb.storage.kv.get<Record<string, FamilyNote>>(KV)) ?? {};
  async function write(threadId: string, note: FamilyNote | null) {
    const all = await read();
    if (note) all[threadId] = note;
    else if (threadId in all) delete all[threadId];
    else return;
    await bb.storage.kv.set(KV, all);
  }

  const ref = (thread: { id: string; title: string | null; titleFallback?: string | null }): ThreadRef => ({
    id: thread.id,
    title: thread.title ?? thread.titleFallback ?? "Untitled",
  });

  /**
   * Steer the child's note into its running turn. Never starts a turn: an idle
   * thread is left alone, and a send bb queued instead of steering is taken back.
   */
  async function deliver(threadId: string): Promise<void> {
    const note = (await read())[threadId];
    if (!note) return;
    if (!(await deps.enabled())) {
      await write(threadId, null);
      return;
    }
    // A failed lookup keeps the note for the next turn; archiving drops it.
    const thread = await bb.sdk.threads.get({ threadId }).catch(() => undefined);
    if (thread === undefined) return;
    if ((thread.parentThreadId ?? null) !== note.parentId) {
      // Its parent changed since: the note is no longer true.
      await write(threadId, null);
      return;
    }
    if (thread.status !== "active") return;
    try {
      const sent = await bb.sdk.threads.send({ threadId, mode: "steer", input: [{ type: "text", text: note.text, mentions: [] }] });
      if (sent.delivery === "queued") {
        // bb could not join the turn now; a queued row would start a turn of its own later.
        const removed = await bb.sdk.threads.queuedMessages.delete({ threadId, queuedMessageId: sent.queuedMessage.id }).then(() => true, () => false);
        // Not taken back: bb delivers that copy, so don't send it a second time.
        if (!removed) await write(threadId, null);
        return;
      }
      await write(threadId, null);
    } catch (cause) {
      bb.log.warn(`family note for ${threadId} not steered, kept for its next turn: ${String(cause)}`);
    }
  }

  function reparent({ threadId, parentThreadId, sectionId, via }: Reparent): Promise<{ changed: boolean }> {
    return locked(async () => {
      const child = await bb.sdk.threads.get({ threadId });
      if (parentThreadId !== null) {
        const ancestors = await bb.sdk.threads.experimental_listAncestors({ threadIds: [parentThreadId] });
        const row = ancestors.threads.find((item) => item.threadId === parentThreadId);
        if (!row) throw new Error("That thread no longer exists.");
        if (makesLoop(threadId, parentThreadId, row.ancestorIds)) throw new Error("A thread can't go under itself or one of its own child threads.");
      }
      const oldParentId = child.parentThreadId ?? null;
      const from = child.sectionId ?? null;
      const parentChanges = oldParentId !== parentThreadId;
      // Detached without a section, bb would copy the old parent's section onto it: keep its own.
      const to = sectionId !== undefined ? sectionId : from;
      if (!parentChanges && to === from) return { changed: false };
      await bb.sdk.threads.update({ threadId, ...(parentChanges ? { parentThreadId } : {}), ...(to !== from || parentChanges ? { sectionId: to } : {}) });
      if (to !== from) await deps.logMove(threadId, from, to, via);
      if (!parentChanges) return { changed: false };
      bb.log.info(`parent of ${threadId} changed from ${oldParentId ?? "none"} to ${parentThreadId ?? "none"} via ${via}`);
      if (!(await deps.enabled())) {
        await write(threadId, null);
        return { changed: true };
      }
      // A parent that is gone (deleted) is left out of the note.
      const [oldParent, newParent] = await Promise.all([
        oldParentId ? bb.sdk.threads.get({ threadId: oldParentId }).then(ref, () => null) : null,
        parentThreadId ? bb.sdk.threads.get({ threadId: parentThreadId }).then(ref) : null,
      ]);
      const text = childNote(oldParent, newParent);
      await write(threadId, text ? { text, parentId: parentThreadId, at: Date.now() } : null);
      // A child that is running hears now.
      await deliver(threadId);
      return { changed: true };
    });
  }

  bb.events.on("thread.active", ({ thread }) => {
    void locked(() => deliver(thread.id)).catch((cause) => bb.log.warn(`family note for ${thread.id}: ${String(cause)}`));
  });
  bb.events.on("thread.archived", ({ thread }) => {
    void locked(() => write(thread.id, null));
  });

  return { reparent, pending: async (threadId: string) => (await read())[threadId] ?? null };
}
