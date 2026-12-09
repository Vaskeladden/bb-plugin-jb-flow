import assert from "node:assert/strict";
import { test } from "node:test";
import { planFamilySnooze, sectionOnWake, sectionSnoozedFrom, sleepingAncestor, type FamilyMove, type FamilyThread, type Follower } from "./snooze-section.ts";

const SNOOZED = "sec_snoozed";

test("a snoozed thread remembers the section it was in", () => {
  assert.equal(sectionSnoozedFrom(undefined, "sec_infra", SNOOZED), "sec_infra");
  assert.equal(sectionSnoozedFrom(undefined, null, SNOOZED), null);
});

test("snoozing it again keeps the first section, not Snoozed", () => {
  assert.equal(sectionSnoozedFrom("sec_infra", SNOOZED, SNOOZED), "sec_infra");
  // Moved by hand while snoozed, then snoozed again: still the section it first came from.
  assert.equal(sectionSnoozedFrom("sec_infra", "sec_research", SNOOZED), "sec_infra");
});

test("a thread found in Snoozed without a record never names Snoozed as its home", () => {
  assert.equal(sectionSnoozedFrom(undefined, SNOOZED, SNOOZED), null);
  assert.equal(sectionSnoozedFrom(null, SNOOZED, SNOOZED), null);
});

test("waking puts it back in that section, or in Unassigned when the section is gone", () => {
  assert.equal(sectionOnWake("sec_infra", ["sec_research", "sec_infra", SNOOZED]), "sec_infra");
  assert.equal(sectionOnWake("sec_deleted", ["sec_research", SNOOZED]), null);
  assert.equal(sectionOnWake(null, ["sec_research", SNOOZED]), null);
});

test("snooze, snooze again, wake: back where it started", () => {
  const first = sectionSnoozedFrom(undefined, "sec_infra", SNOOZED);
  const second = sectionSnoozedFrom(first, SNOOZED, SNOOZED);
  assert.equal(sectionOnWake(second, ["sec_infra", SNOOZED]), "sec_infra");
});

// --- a snoozed thread's family ------------------------------------------------

const t = (id: string, sectionId: string | null, parentThreadId: string | null = null): FamilyThread => ({ id, sectionId, parentThreadId });
const SECTIONS = ["sec_errors", "sec_infra", SNOOZED];
const follows = (followsThreadId: string, fromSectionId: string | null): Follower => ({ followsThreadId, fromSectionId, at: 1 });

/** Apply a plan to the threads and followers, as the server does. */
function apply(threads: FamilyThread[], followers: Record<string, Follower>, moves: FamilyMove[]) {
  const next = threads.map((thread) => ({ ...thread }));
  const nextFollowers = { ...followers };
  for (const move of moves) {
    const thread = next.find((candidate) => candidate.id === move.threadId);
    if (move.kind === "sleep") {
      thread!.sectionId = SNOOZED;
      nextFollowers[move.threadId] = follows(move.followsThreadId, move.fromSectionId);
    } else {
      if (move.kind === "wake") thread!.sectionId = move.toSectionId;
      delete nextFollowers[move.threadId];
    }
  }
  return { threads: next, followers: nextFollowers };
}

test("snoozing a parent takes its children and grandchildren into Snoozed, each remembering its own section", () => {
  const threads = [t("parent", SNOOZED), t("child", "sec_errors", "parent"), t("other", "sec_infra", "parent"), t("grandchild", null, "child"), t("stranger", "sec_errors")];
  const moves = planFamilySnooze(threads, SNOOZED, new Set(["parent"]), {}, SECTIONS);
  assert.deepEqual(moves, [
    { kind: "sleep", threadId: "child", followsThreadId: "parent", fromSectionId: "sec_errors" },
    { kind: "sleep", threadId: "other", followsThreadId: "parent", fromSectionId: "sec_infra" },
    { kind: "sleep", threadId: "grandchild", followsThreadId: "parent", fromSectionId: null },
  ]);
  // Running it again on the result plans nothing.
  const after = apply(threads, {}, moves);
  assert.deepEqual(planFamilySnooze(after.threads, SNOOZED, new Set(["parent"]), after.followers, SECTIONS), []);
});

test("waking the parent brings the family back: own section, else the parent's", () => {
  const followers = { child: follows("parent", "sec_errors"), grandchild: follows("parent", null), gone: follows("parent", "sec_deleted") };
  const threads = [t("parent", "sec_infra"), t("child", SNOOZED, "parent"), t("grandchild", SNOOZED, "child"), t("gone", SNOOZED, "parent")];
  const moves = planFamilySnooze(threads, SNOOZED, new Set(), followers, SECTIONS);
  assert.deepEqual(moves, [
    { kind: "wake", threadId: "child", toSectionId: "sec_errors" },
    { kind: "wake", threadId: "gone", toSectionId: "sec_infra" },
    // The grandchild without a section of its own goes where its (just woken) parent went.
    { kind: "wake", threadId: "grandchild", toSectionId: "sec_errors" },
  ]);
});

test("a child spawned under a snoozed parent sleeps with it and wakes into the parent's section", () => {
  const asleep = planFamilySnooze([t("parent", SNOOZED), t("new", null, "parent")], SNOOZED, new Set(["parent"]), {}, SECTIONS);
  assert.deepEqual(asleep, [{ kind: "sleep", threadId: "new", followsThreadId: "parent", fromSectionId: null }]);
  const woken = planFamilySnooze([t("parent", "sec_errors"), t("new", SNOOZED, "parent")], SNOOZED, new Set(), { new: follows("parent", null) }, SECTIONS);
  assert.deepEqual(woken, [{ kind: "wake", threadId: "new", toSectionId: "sec_errors" }]);
});

test("a child with its own snooze keeps its own timer: not woken by the parent, not moved while asleep", () => {
  const threads = [t("parent", "sec_infra"), t("child", SNOOZED, "parent"), t("grandchild", SNOOZED, "child")];
  const moves = planFamilySnooze(threads, SNOOZED, new Set(["child"]), { grandchild: follows("child", null) }, SECTIONS);
  assert.deepEqual(moves, []);
});

test("a child whose own snooze ran out while the parent still sleeps goes back into Snoozed", () => {
  // wake() put it back in its section; the parent is still in Snoozed.
  const moves = planFamilySnooze([t("parent", SNOOZED), t("child", "sec_errors", "parent")], SNOOZED, new Set(["parent"]), {}, SECTIONS);
  assert.deepEqual(moves, [{ kind: "sleep", threadId: "child", followsThreadId: "parent", fromSectionId: "sec_errors" }]);
});

test("a family snoozed before this rule is reconciled: children left in the old section are brought in", () => {
  // The parent sleeps with its own timer; five review children sit in the section it came from.
  const children = ["a", "b", "c", "d", "e"].map((id) => t(id, "sec_errors", "mother"));
  const moves = planFamilySnooze([t("mother", SNOOZED), ...children], SNOOZED, new Set(["mother"]), {}, SECTIONS);
  assert.equal(moves.length, 5);
  assert.ok(moves.every((move) => move.kind === "sleep" && move.followsThreadId === "mother" && move.fromSectionId === "sec_errors"));
});

test("a follower sleeps with the nearest ancestor that has a timer, even through a parent asleep without one", () => {
  const threads = [t("root", SNOOZED), t("middle", SNOOZED, "root"), t("leaf", "sec_errors", "middle")];
  const moves = planFamilySnooze(threads, SNOOZED, new Set(["root"]), { middle: follows("root", "sec_infra") }, SECTIONS);
  assert.deepEqual(moves, [{ kind: "sleep", threadId: "leaf", followsThreadId: "root", fromSectionId: "sec_errors" }]);
});

test("follower records of archived threads, or of threads taken out of Snoozed by hand with every ancestor awake, are forgotten", () => {
  const threads = [t("parent", "sec_infra"), t("moved", "sec_errors", "parent")];
  const moves = planFamilySnooze(threads, SNOOZED, new Set(), { moved: follows("parent", "sec_errors"), archived: follows("parent", null) }, SECTIONS);
  assert.deepEqual(moves, [{ kind: "forget", threadId: "archived" }, { kind: "forget", threadId: "moved" }]);
});

test("threads in Snoozed by hand, without a record, are left alone; nothing happens without a Snoozed section", () => {
  assert.deepEqual(planFamilySnooze([t("loose", SNOOZED), t("child", SNOOZED, "loose")], SNOOZED, new Set(), {}, SECTIONS), []);
  assert.deepEqual(planFamilySnooze([t("parent", "sec_infra"), t("child", "sec_errors", "parent")], null, new Set(), {}, SECTIONS), []);
});

test("a parent loop does not hang the planner", () => {
  const moves = planFamilySnooze([t("a", SNOOZED, "b"), t("b", "sec_errors", "a")], SNOOZED, new Set(["a"]), {}, SECTIONS);
  assert.deepEqual(moves, [{ kind: "sleep", threadId: "b", followsThreadId: "a", fromSectionId: "sec_errors" }]);
  assert.equal(sleepingAncestor("a", (id) => (id === "a" ? "b" : "a"), () => false), null);
});
