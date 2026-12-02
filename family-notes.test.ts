import assert from "node:assert/strict";
import { test } from "node:test";
import { familyNotes, joinNotes, makesLoop, NOTE_TTL_MS, queueNote } from "./family-notes.ts";

const child = { id: "thr_child", title: "Fix login" };
const alex = { id: "thr_alex", title: "Billing" };
const sam = { id: "thr_sam", title: "Release" };

test("moving a top-level thread under a parent tells the child and the new parent", () => {
  const notes = familyNotes(child, null, alex, 1);
  assert.deepEqual([...notes.keys()].sort(), ["thr_alex", "thr_child"]);
  assert.match(notes.get("thr_child")!.text, /now a child thread of «Billing» \(thr_alex\)\. Report to it/);
  assert.match(notes.get("thr_alex")!.text, /«Fix login» \(thr_child\) is now a child thread of this one\. Its reports come to you/);
});

test("moving a child to another parent tells all three", () => {
  const notes = familyNotes(child, alex, sam, 1);
  assert.deepEqual([...notes.keys()].sort(), ["thr_alex", "thr_child", "thr_sam"]);
  assert.match(notes.get("thr_child")!.text, /child thread of «Release» \(thr_sam\) instead of «Billing»/);
  assert.match(notes.get("thr_alex")!.text, /no longer a child thread of this one; it reports to «Release»/);
  assert.match(notes.get("thr_sam")!.text, /is now a child thread of this one/);
});

test("taking a child out of its family tells the child and the old parent", () => {
  const notes = familyNotes(child, alex, null, 1);
  assert.deepEqual([...notes.keys()].sort(), ["thr_alex", "thr_child"]);
  assert.match(notes.get("thr_child")!.text, /no longer a child thread of «Billing».*no longer report to it/);
  assert.match(notes.get("thr_alex")!.text, /Its reports no longer come to you/);
});

test("a later note on the same matter replaces the undelivered one, others stay", () => {
  const first = familyNotes(child, null, alex, 1).get("thr_child")!;
  const second = familyNotes(child, alex, sam, 2).get("thr_child")!;
  const other = { key: "child:thr_other", text: "other", at: 1 };
  const pending = queueNote(queueNote([other], first), second);
  assert.deepEqual(pending, [other, second]);
  assert.equal(joinNotes(pending), `other\n\n${second.text}`);
});

test("stale notes drop when a new one comes", () => {
  const old = { key: "child:thr_x", text: "old", at: 0 };
  const fresh = { key: "parent", text: "new", at: NOTE_TTL_MS + 1 };
  assert.deepEqual(queueNote([old], fresh), [fresh]);
});

test("a thread can't go under itself or its own descendant", () => {
  assert.equal(makesLoop("a", "a", []), true);
  assert.equal(makesLoop("a", "grandchild", ["child", "a", "root"]), true);
  assert.equal(makesLoop("a", "b", ["root"]), false);
});
