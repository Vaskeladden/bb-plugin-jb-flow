import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProgressFence, parseProgressLine, stripThreadTags } from "./progress-fence.ts";

test("reads label, status, percent, tone and the child thread ids of a Progress line", () => {
  assert.deepEqual(parseProgressLine("[██████░░░░] Review   60%  ← here {thr_abc123}"), {
    kind: "bar", label: "Review", status: "60%", percent: 60, tone: "doing", here: true, threadIds: ["thr_abc123"],
  });
  assert.deepEqual(parseProgressLine("[██████████] Build done"), {
    kind: "bar", label: "Build", status: "done", percent: 100, tone: "done", here: false, threadIds: [],
  });
  assert.equal(parseProgressLine("[░░░░░░░░░░] Live, and the reporter told   waiting").tone, "waiting");
  assert.equal(parseProgressLine("[░░░░░░░░░░] Live, and the reporter told   waiting").label, "Live, and the reporter told");
  assert.equal(parseProgressLine("[░░░░░░░░░░] Ship").tone, "todo");
  assert.deepEqual(parseProgressLine("[███░░] Import (two helpers)   30% {thr_a1} {thr_b2}").threadIds, ["thr_a1", "thr_b2"]);
});

test("keeps lines without a bar as notes and drops empty ones", () => {
  assert.deepEqual(parseProgressFence("[██████████] Build   done\n\n7 of 11 child threads done\n"), [
    { kind: "bar", label: "Build", status: "done", percent: 100, tone: "done", here: false, threadIds: [] },
    { kind: "text", text: "7 of 11 child threads done", threadIds: [] },
  ]);
  assert.equal(stripThreadTags("Export   done {thr_x9}"), "Export   done");
});
