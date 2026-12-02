// Change a thread's parent from the sidebar (drag a row onto another row, or
// out of its family) and tell the threads involved.
//
// The notes must never wake an idle thread: a new turn spends usage. bb has no
// "show this on the thread's next turn" delivery, so jb-flow keeps the note
// and steers it into the thread's next turn as soon as that turn starts
// (`thread.active`). A thread that is running right now gets it at once.

import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** One thread's view of a family change. */
export type FamilyNote = {
  /** A later note with the same key replaces an undelivered earlier one. */
  key: string;
  text: string;
  at: number;
};

type ThreadRef = { id: string; title: string };

const PREFIX = "Thread family changed in the sidebar:";
/** An undelivered note older than this is stale; the thread has moved on. */
export const NOTE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const name = (thread: ThreadRef) => `«${thread.title}» (${thread.id})`;

/**
 * What each thread hears when `child` moves from `oldParent` to `newParent`
 * (either may be null). Keyed by the thread that should read it.
 */
export function familyNotes(child: ThreadRef, oldParent: ThreadRef | null, newParent: ThreadRef | null, at: number): Map<string, FamilyNote> {
  const notes = new Map<string, FamilyNote>();
  const add = (threadId: string, key: string, text: string) => notes.set(threadId, { key, text: `${PREFIX} ${text}`, at });
  if (newParent) {
    add(child.id, "parent", oldParent
      ? `you are now a child thread of ${name(newParent)} instead of ${name(oldParent)}. Report to ${name(newParent)} from now on.`
      : `you are now a child thread of ${name(newParent)}. Report to it from now on.`);
    add(newParent.id, `child:${child.id}`, `${name(child)} is now a child thread of this one. Its reports come to you from now on.`);
  } else if (oldParent) {
    add(child.id, "parent", `you are no longer a child thread of ${name(oldParent)}. You no longer report to it.`);
  }
  if (oldParent) {
    add(oldParent.id, `child:${child.id}`, newParent
      ? `${name(child)} is no longer a child thread of this one; it reports to ${name(newParent)} now.`
      : `${name(child)} is no longer a child thread of this one. Its reports no longer come to you.`);
  }
  return notes;
}

/** Add a note to a thread's pending ones: same key replaces, stale ones drop. */
export function queueNote(pending: readonly FamilyNote[], note: FamilyNote): FamilyNote[] {
  return [...pending.filter((item) => item.key !== note.key && note.at - item.at < NOTE_TTL_MS), note];
}

/** Pending notes as one message, oldest first. */
export function joinNotes(notes: readonly FamilyNote[]): string {
  return notes.map((note) => note.text).join("\n\n");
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
    moveThread: (threadId: string, sectionId: string | null, via: string) => Promise<void>;
    enabled: () => Promise<boolean>;
  },
) {
  const KV = "familyNotes";
  let lock: Promise<unknown> = Promise.resolve();
  const locked = <T>(run: () => Promise<T>): Promise<T> => {
    const next = lock.then(run, run);
    lock = next.catch(() => undefined);
    return next;
  };
  const read = async () => (await bb.storage.kv.get<Record<string, FamilyNote[]>>(KV)) ?? {};

  async function title(threadId: string): Promise<ThreadRef> {
    const thread = await bb.sdk.threads.get({ threadId });
    return { id: thread.id, title: thread.title ?? thread.titleFallback ?? "Untitled" };
  }

  /** Steer `text` into the thread's running turn. Never starts one: an idle thread is left alone. */
  async function steer(threadId: string, text: string): Promise<boolean> {
    const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
    if (thread?.status !== "active") return false;
    try {
      await bb.sdk.threads.send({ threadId, mode: "steer", input: [{ type: "text", text, mentions: [] }] });
      return true;
    } catch (cause) {
      bb.log.warn(`family note for ${threadId} not steered, kept for its next turn: ${String(cause)}`);
      return false;
    }
  }

  /** Deliver what is pending for a thread now if it is running; otherwise keep it. */
  function flush(threadId: string): Promise<void> {
    return locked(async () => {
      const all = await read();
      const pending = (all[threadId] ?? []).filter((note) => Date.now() - note.at < NOTE_TTL_MS);
      if (pending.length === 0) {
        if (all[threadId]) {
          delete all[threadId];
          await bb.storage.kv.set(KV, all);
        }
        return;
      }
      if (!(await steer(threadId, joinNotes(pending)))) return;
      const latest = await read();
      // Notes added while this one was in flight stay for the next turn.
      const left = (latest[threadId] ?? []).filter((note) => !pending.some((sent) => sent.key === note.key && sent.at === note.at));
      if (left.length) latest[threadId] = left;
      else delete latest[threadId];
      await bb.storage.kv.set(KV, latest);
    });
  }

  async function keep(notes: Map<string, FamilyNote>) {
    await locked(async () => {
      const all = await read();
      for (const [threadId, note] of notes) all[threadId] = queueNote(all[threadId] ?? [], note);
      await bb.storage.kv.set(KV, all);
    });
    // A thread that is running gets its note now.
    await Promise.all([...notes.keys()].map(flush));
  }

  async function reparent({ threadId, parentThreadId, sectionId, via }: Reparent): Promise<{ changed: boolean }> {
    const child = await bb.sdk.threads.get({ threadId });
    if (parentThreadId !== null) {
      const ancestors = await bb.sdk.threads.experimental_listAncestors({ threadIds: [parentThreadId] });
      const row = ancestors.threads.find((item) => item.threadId === parentThreadId);
      if (!row) throw new Error("That thread no longer exists.");
      if (makesLoop(threadId, parentThreadId, row.ancestorIds)) throw new Error("A thread can't go under itself or one of its own child threads.");
    }
    const oldParentId = child.parentThreadId ?? null;
    if (sectionId !== undefined && sectionId !== child.sectionId) await deps.moveThread(threadId, sectionId, via);
    if (oldParentId === parentThreadId) return { changed: false };
    await bb.sdk.threads.update({ threadId, parentThreadId });
    bb.log.info(`parent of ${threadId} changed from ${oldParentId ?? "none"} to ${parentThreadId ?? "none"} via ${via}`);
    if (await deps.enabled()) {
      // A parent that is gone (deleted) just isn't told.
      const [oldParent, newParent] = await Promise.all([
        oldParentId ? title(oldParentId).catch(() => null) : null,
        parentThreadId ? title(parentThreadId) : null,
      ]);
      const me = { id: child.id, title: child.title ?? child.titleFallback ?? "Untitled" };
      await keep(familyNotes(me, oldParent, newParent, Date.now()));
    }
    return { changed: true };
  }

  bb.events.on("thread.active", ({ thread }) => {
    void flush(thread.id).catch((cause) => bb.log.warn(`family notes for ${thread.id}: ${String(cause)}`));
  });
  bb.events.on("thread.archived", ({ thread }) => {
    void locked(async () => {
      const all = await read();
      if (!all[thread.id]) return;
      delete all[thread.id];
      await bb.storage.kv.set(KV, all);
    });
  });

  return { reparent, flush, pending: async (threadId: string) => (await read())[threadId] ?? [] };
}
