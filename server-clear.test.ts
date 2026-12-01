import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import plugin from "./server";

const CLEARED_AT = Date.UTC(2026, 10, 30, 12, 0);
const report = ["**Goal:** Ship the old page.", "**Done:** The draft.", "**Next:** Merge it.", "", "### Progress", "[█████░░░░░] Page 50%"].join("\n");

/** What jb-flow keeps for t1 (the thread cleared) and t2 (another thread), as it stores it. */
async function seed(kv: { set: (key: string, value: unknown) => Promise<void> }) {
  const later = Date.now() + 3_600_000;
  await kv.set("awaiting", { t1: 1, t2: 1 });
  await kv.set("promised", { t1: 1 });
  await kv.set("waitingOthers", { t1: 1 });
  await kv.set("parked", { t1: 1 });
  await kv.set("autoContinue", { t1: { resetsAt: later, queuedMessageId: "q1" } });
  await kv.set("ciWatches", { "t1:acme/web-app#7": { threadId: "t1", repo: "acme/web-app", pr: 7, watchFor: "both", since: 1, headSha: null }, "t2:acme/web-app#8": { threadId: "t2", repo: "acme/web-app", pr: 8, watchFor: "both", since: 1, headSha: null } });
  await kv.set("runWatches", { "t1:acme/web-app/runs/9": { threadId: "t1", repo: "acme/web-app", runId: 9, label: "Deploy", since: 1 } });
  await kv.set("releaseWaiters", { "t1@web-app": { threadId: "t1", projectName: "web-app", since: 1 } });
  await kv.set("thread-status:t1", { threadId: "t1", report: null, latest: "Old reply", latestAt: 1, replyHash: "x" });
  await kv.set("statusCopyLatest:t1", { copyId: "thr_copy01", at: 1, reply: report });
  await kv.set("tags", { t1: ["billing"] });
  await kv.set("autoContinueThreads", { t1: true });
}

it("Clear wipes the agent's context, then forgets what jb-flow kept about the old conversation", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow" });
  await seed(bb.storage.kv);
  await plugin(bb);
  const clearContext = vi.fn(async () => ({ ok: true as const }));
  const deleteQueued = vi.fn(async () => ({ ok: true }));
  harness.sdk.stub("threads.clearContext", clearContext);
  harness.sdk.stub("threads.queuedMessages.delete", deleteQueued);

  expect(await harness.callRpc("thread_clear", { threadId: "t1" })).toEqual({ ok: true });
  expect(clearContext).toHaveBeenCalledWith({ threadId: "t1" });
  const kv = bb.storage.kv;
  expect(await kv.get("awaiting")).toEqual({ t2: 1 });
  expect(await kv.get("promised")).toEqual({});
  expect(await kv.get("waitingOthers")).toEqual({});
  expect(await kv.get("autoContinue")).toEqual({});
  // The queued "continue" is taken back too.
  expect(deleteQueued).toHaveBeenCalledWith({ threadId: "t1", queuedMessageId: "q1" });
  expect(Object.keys((await kv.get<object>("ciWatches")) ?? {})).toEqual(["t2:acme/web-app#8"]);
  expect(await kv.get("runWatches")).toEqual({});
  expect(await kv.get("releaseWaiters")).toEqual({});
  expect(await kv.get("thread-status:t1")).toBeUndefined();
  expect(await kv.get("statusCopyLatest:t1")).toBeUndefined();
  // About the thread, not the conversation: these stay.
  expect(await kv.get("tags")).toEqual({ t1: ["billing"] });
  expect(await kv.get("autoContinueThreads")).toEqual({ t1: true });
  // Park is gone; its old flags are dropped at load.
  expect(await kv.get("parked")).toBeUndefined();
});

it("changes nothing when bb refuses the clear", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow" });
  await seed(bb.storage.kv);
  await plugin(bb);
  harness.sdk.stub("threads.clearContext", async () => {
    throw new Error("thread is running");
  });
  await expect(harness.callRpc("thread_clear", { threadId: "t1" })).rejects.toThrow(/thread is running/);
  expect(await bb.storage.kv.get("awaiting")).toEqual({ t1: 1, t2: 1 });
  expect(Object.keys((await bb.storage.kv.get<object>("ciWatches")) ?? {})).toHaveLength(2);
  expect(await bb.storage.kv.get("thread-status:t1")).toBeDefined();
});

it("scopes Status and Ultrastatus to the work since the latest clear, on a new board", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow" });
  await plugin(bb);
  const sent: string[] = [];
  harness.sdk.stub("threads.list", async () => [
    makeThreadResponse({ id: "t1" }),
    makeThreadResponse({ id: "c_old", parentThreadId: "t1", title: "Old helper", createdAt: CLEARED_AT - 60_000 }),
    makeThreadResponse({ id: "c_new", parentThreadId: "t1", title: "New helper", createdAt: CLEARED_AT + 60_000 }),
  ]);
  harness.sdk.stub("threads.get", async ({ threadId }: { threadId: string }) => makeThreadResponse({ id: threadId }));
  harness.sdk.stub("threads.events.list", async ({ threadId, types }: { threadId: string; types?: string[] }) =>
    threadId === "t1" && types?.includes("thread/context/cleared") ? [{ id: "e1", seq: 42, createdAt: CLEARED_AT, type: "thread/context/cleared", threadId, scope: {}, data: {} }] : [],
  );
  // The board was last published before the clear: it is the old job's.
  harness.sdk.stub("plugins.callRpc", async () => ({ versions: [{ id: "v1", title: "Old job", at: CLEARED_AT - 1 }] }));
  harness.sdk.stub("threads.send", async ({ input }: { input: Array<{ text: string }> }) => {
    sent.push(input[0]!.text);
    return { delivery: "sent" };
  });

  await harness.callRpc("thread_status_request", { threadId: "t1", kind: "ultra", board: "update", inChat: true });
  const ultra = sent.at(-1)!;
  expect(ultra).toContain("This thread's context was last cleared at 2026-11-30 12:00 UTC (event 42)");
  expect(ultra).toContain("`bb thread log t1 --json --after-seq 42 --all`");
  expect(ultra).toContain('`mode: "new"`');
  expect(ultra).not.toContain('`mode: "update"`');
  expect(ultra).toMatch(/c_old "Old helper"[^\n]*started before the clear/);
  expect(ultra).not.toMatch(/c_new "New helper"[^\n]*started before the clear/);

  await harness.callRpc("thread_status_request", { threadId: "t1", kind: "status", inChat: true });
  const status = sent.at(-1)!;
  expect(status).toContain("(event 42)");
  // Status updates a board; the old job's board is left alone.
  expect(status).not.toContain("Old job");
});
