import assert from "node:assert/strict";
import { test } from "node:test";
import { childNote, makesLoop } from "./family-notes.ts";

const alex = { id: "thr_alex", title: "Billing" };
const sam = { id: "thr_sam", title: "Release" };

test("a thread put under a parent learns who it reports to", () => {
  assert.match(childNote(null, alex)!, /now a child thread of «Billing» \(thr_alex\)\. Report to it from now on\./);
});

test("a child moved to another parent learns both", () => {
  assert.match(childNote(alex, sam)!, /child thread of «Release» \(thr_sam\) instead of «Billing» \(thr_alex\)\. Report to «Release»/);
});

test("a child taken out of its family learns it no longer reports there", () => {
  assert.match(childNote(alex, null)!, /no longer a child thread of «Billing» \(thr_alex\) and no longer report to it/);
});

test("nothing to say without a parent on either side", () => {
  assert.equal(childNote(null, null), null);
});

test("a thread can't go under itself or its own descendant", () => {
  assert.equal(makesLoop("a", "a", []), true);
  assert.equal(makesLoop("a", "grandchild", ["child", "a", "root"]), true);
  assert.equal(makesLoop("a", "b", ["root"]), false);
});
