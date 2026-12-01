import assert from "node:assert/strict";
import { test } from "node:test";
import { beforeClear, latestClear, outputSinceClear, replyBeforeClear } from "./context-clear.ts";

type Row = { seq: number; createdAt: number; type: string };

/** A thread's event log and last reply, read the way bb answers `events.list` and `output`. */
function fakeThreads(rows: Row[], output: string | null = "Last reply") {
  const calls: unknown[] = [];
  const threads = {
    events: {
      list: async (args: { afterSeq?: string; order?: "asc" | "desc"; limit?: string; types?: readonly string[] }) => {
        calls.push(args);
        let found = rows.filter((row) => (args.types ?? [row.type]).includes(row.type) && row.seq > Number(args.afterSeq ?? 0));
        if (args.order === "desc") found = found.reverse();
        return found.slice(0, Number(args.limit ?? 100)) as never;
      },
    },
    output: async () => ({ output }),
  };
  return { threads: threads as never, calls };
}

test("the latest clear is the newest thread/context/cleared event", async () => {
  const { threads } = fakeThreads([
    { seq: 3, createdAt: 300, type: "thread/context/cleared" },
    { seq: 5, createdAt: 500, type: "turn/completed" },
    { seq: 8, createdAt: 800, type: "thread/context/cleared" },
  ]);
  assert.deepEqual(await latestClear(threads, "t1"), { seq: 8, at: 800 });
});

test("a thread never cleared, or whose log can't be read, has no clear", async () => {
  assert.equal(await latestClear(fakeThreads([{ seq: 1, createdAt: 100, type: "turn/completed" }]).threads, "t1"), null);
  const broken = { events: { list: async () => Promise.reject(new Error("offline")) } } as never;
  assert.equal(await latestClear(broken, "t1"), null);
  // A host without the event log at all.
  assert.equal(await latestClear({} as never, "t1"), null);
});

test("the last reply came before the clear until a turn finishes after it", async () => {
  const cleared = [
    { seq: 4, createdAt: 400, type: "turn/completed" },
    { seq: 6, createdAt: 600, type: "thread/context/cleared" },
  ];
  assert.equal(await replyBeforeClear(fakeThreads(cleared).threads, "t1"), true);
  assert.equal(await outputSinceClear(fakeThreads(cleared).threads, "t1"), null);
  const answered = [...cleared, { seq: 9, createdAt: 900, type: "turn/completed" }];
  assert.equal(await replyBeforeClear(fakeThreads(answered).threads, "t1"), false);
  assert.equal(await outputSinceClear(fakeThreads(answered, "Fresh reply").threads, "t1"), "Fresh reply");
  // Never cleared: the reply as it is.
  assert.equal(await outputSinceClear(fakeThreads([{ seq: 4, createdAt: 400, type: "turn/completed" }]).threads, "t1"), "Last reply");
});

test("only asks for turns after the clear, one row at a time", async () => {
  const { threads, calls } = fakeThreads([{ seq: 6, createdAt: 600, type: "thread/context/cleared" }]);
  await replyBeforeClear(threads, "t1");
  assert.deepEqual(calls, [
    { threadId: "t1", types: ["thread/context/cleared"], order: "desc", limit: "1" },
    { threadId: "t1", afterSeq: "6", types: ["turn/completed"], order: "asc", limit: "1" },
  ]);
});

test("a record from the moment of the clear or before is the old conversation's", () => {
  const clear = { seq: 6, at: 600 };
  assert.equal(beforeClear(599, clear), true);
  assert.equal(beforeClear(600, clear), true);
  assert.equal(beforeClear(601, clear), false);
  assert.equal(beforeClear(1, null), false);
});
