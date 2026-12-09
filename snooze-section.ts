// Which section a snoozed thread came from, and where it goes when it wakes.
// The Snoozed section is only a parking place: a thread must come back to the
// section it was in, however many times it was snoozed again in between.

/**
 * The section to remember when a thread is snoozed. A thread snoozed again
 * keeps the section it first came from; one that already sits in Snoozed
 * without a record came from nowhere we know (null: Unassigned).
 */
export function sectionSnoozedFrom(remembered: string | null | undefined, current: string | null, snoozedSectionId: string): string | null {
  return remembered ?? (current === snoozedSectionId ? null : current);
}

/** Where a woken thread goes: the section it came from, or Unassigned (null) when that section is gone. */
export function sectionOnWake(fromSectionId: string | null, existingSectionIds: readonly string[]): string | null {
  return fromSectionId !== null && existingSectionIds.includes(fromSectionId) ? fromSectionId : null;
}

// --- a snoozed thread's family ---------------------------------------------
// A child must never be left behind when its parent is snoozed: the sidebar
// would show it cut off, at the top level of the old section. So every live
// descendant of a thread in Snoozed sits in Snoozed too, as a follower: it
// has no timer of its own, remembers its own section, and wakes when no
// ancestor sleeps any more. A descendant with its own snooze keeps its own
// timer; when that runs out while an ancestor still sleeps, it stays in
// Snoozed as a follower.

/** The fields of a live (not archived) thread this rule reads. */
export type FamilyThread = { id: string; parentThreadId: string | null; sectionId: string | null };

/** A thread in Snoozed because an ancestor is. */
export type Follower = {
  /** The ancestor it sleeps with: the nearest one with its own snooze, else the nearest one in Snoozed. */
  followsThreadId: string;
  /** Its own section to go back to; null: its parent's section at wake time. */
  fromSectionId: string | null;
  at: number;
};

export type FamilyMove =
  | { kind: "sleep"; threadId: string; followsThreadId: string; fromSectionId: string | null }
  | { kind: "wake"; threadId: string; toSectionId: string | null }
  | { kind: "forget"; threadId: string };

/** The nearest ancestor `asleep` holds for, or null. Walks parent links; a loop stops it. */
export function sleepingAncestor(threadId: string, parentOf: (id: string) => string | null | undefined, asleep: (id: string) => boolean): string | null {
  const seen = new Set([threadId]);
  for (let id = parentOf(threadId); id && !seen.has(id); id = parentOf(id)) {
    if (asleep(id)) return id;
    seen.add(id);
  }
  return null;
}

/**
 * What to do so that every live thread under a thread in Snoozed is in
 * Snoozed too, and every follower whose ancestors are all awake again goes
 * back: to its own section, or to its parent's when it has none or that
 * section is gone. Threads with their own snooze (`own`) in Snoozed, and
 * threads someone put in Snoozed by hand, are left alone. Follower records of
 * threads that left Snoozed or are gone are forgotten. Idempotent: running it
 * on its own result plans nothing.
 */
export function planFamilySnooze(
  threads: readonly FamilyThread[],
  snoozedSectionId: string | null,
  own: ReadonlySet<string>,
  followers: Readonly<Record<string, Follower>>,
  existingSectionIds: readonly string[],
): FamilyMove[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const section = new Map(threads.map((thread) => [thread.id, thread.sectionId]));
  const parentOf = (id: string) => {
    const parent = byId.get(id)?.parentThreadId;
    return parent && byId.has(parent) ? parent : null;
  };
  const inSnoozed = (id: string) => snoozedSectionId !== null && section.get(id) === snoozedSectionId;
  const depth = (id: string) => {
    const seen = new Set([id]);
    for (let at = parentOf(id); at && !seen.has(at); at = parentOf(at)) seen.add(at);
    return seen.size;
  };
  // Parents before children, so a whole family settles in one pass.
  const order = [...threads].sort((a, b) => depth(a.id) - depth(b.id));
  const moves: FamilyMove[] = [];
  const following = new Set(Object.keys(followers).filter((id) => byId.has(id)));
  for (const id of Object.keys(followers)) if (!byId.has(id)) moves.push({ kind: "forget", threadId: id });

  for (const { id } of order) {
    const asleep = inSnoozed(id);
    if (asleep && own.has(id)) continue;
    const ancestor = sleepingAncestor(id, parentOf, inSnoozed);
    if (ancestor !== null && !asleep) {
      // The ancestor it sleeps with: the nearest one with its own timer, so the sidebar can show when it wakes.
      const timed = sleepingAncestor(id, parentOf, (candidate) => inSnoozed(candidate) && own.has(candidate));
      moves.push({ kind: "sleep", threadId: id, followsThreadId: timed ?? ancestor, fromSectionId: section.get(id) ?? null });
      section.set(id, snoozedSectionId);
      following.add(id);
    } else if (ancestor === null && asleep && following.has(id)) {
      const parent = parentOf(id);
      const remembered = sectionOnWake(followers[id]?.fromSectionId ?? null, existingSectionIds);
      const toSectionId = remembered ?? (parent !== null ? (section.get(parent) ?? null) : null);
      moves.push({ kind: "wake", threadId: id, toSectionId });
      section.set(id, toSectionId);
      following.delete(id);
    } else if (!asleep && following.has(id)) {
      // Left Snoozed by hand with every ancestor awake: nothing to bring back.
      moves.push({ kind: "forget", threadId: id });
      following.delete(id);
    }
  }
  return moves;
}
