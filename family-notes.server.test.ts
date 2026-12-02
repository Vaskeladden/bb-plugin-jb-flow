import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import plugin from "./server";

type Status = "idle" | "active";

/** A host with threads `child`, `alex` and `sam`; `parents` and `statuses` can change mid-test. */
async function host(parents: Record<string, string | null>, statuses: Record<string, Status>) {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow" });
  await plugin(bb);
  const titles: Record<string, string> = { child: "Fix login", alex: "Billing", sam: "Release" };
  const thread = (threadId: string) =>
    makeThreadResponse({ id: threadId, title: titles[threadId], parentThreadId: parents[threadId] ?? null, status: statuses[threadId] ?? "idle", sectionId: "sec_a" });
  harness.sdk.stub("threads.get", async ({ threadId }: { threadId: string }) => thread(threadId));
  harness.sdk.stub("threads.experimental_listAncestors", async ({ threadIds }: { threadIds: string[] }) => ({
    threads: threadIds.map((threadId) => {
      const ancestorIds: string[] = [];
      for (let id = parents[threadId]; id; id = parents[id]) ancestorIds.push(id);
      return { threadId, ancestorIds };
    }),
  }));
  const update = vi.fn(async ({ threadId, parentThreadId, sectionId }: { threadId: string; parentThreadId?: string | null; sectionId?: string | null }) => {
    if (parentThreadId !== undefined) parents[threadId] = parentThreadId;
    return thread(threadId);
  });
  harness.sdk.stub("threads.update", update);
  const send = vi.fn(async () => ({ ok: true as const, delivery: "sent" as const }));
  harness.sdk.stub("threads.send", send);
  return { bb, harness, update, send, thread };
}

it("makes a thread a child, steers the note into a running parent and keeps the idle child's note", async () => {
  const parents: Record<string, string | null> = { child: null, alex: null };
  const statuses: Record<string, Status> = { child: "idle", alex: "active" };
  const { bb, harness, update, send, thread } = await host(parents, statuses);

  expect(await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: "alex", via: "drag" })).toEqual({ changed: true });
  expect(update).toHaveBeenCalledWith({ threadId: "child", parentThreadId: "alex" });
  // The running parent hears now, by steering into its turn; nothing starts a turn.
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ threadId: "alex", mode: "steer" }));
  expect(JSON.stringify(send.mock.calls[0])).toContain("«Fix login» (child) is now a child thread of this one");
  // The idle child is not woken: its note waits.
  const pending = await bb.storage.kv.get<Record<string, { text: string }[]>>("familyNotes");
  expect(Object.keys(pending ?? {})).toEqual(["child"]);

  // Its next turn starts (the user wrote to it): the note goes into that turn.
  statuses.child = "active";
  await harness.emitThreadEvent("thread.active", { thread: thread("child") });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: "child", mode: "steer" }));
  expect(JSON.stringify(send.mock.calls[1])).toContain("now a child thread of «Billing» (alex)");
  await vi.waitFor(async () => expect(await bb.storage.kv.get("familyNotes")).toEqual({}));
});

it("detaches a child into a section and tells both, without waking either", async () => {
  const parents: Record<string, string | null> = { child: "alex", alex: null };
  const { bb, harness, update, send } = await host(parents, { child: "idle", alex: "idle" });

  expect(await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: null, sectionId: "sec_b", via: "drag" })).toEqual({ changed: true });
  expect(update).toHaveBeenCalledWith({ threadId: "child", sectionId: "sec_b" });
  expect(update).toHaveBeenCalledWith({ threadId: "child", parentThreadId: null });
  expect(send).not.toHaveBeenCalled();
  const pending = (await bb.storage.kv.get<Record<string, { text: string }[]>>("familyNotes"))!;
  expect(pending.child[0].text).toContain("no longer a child thread of «Billing»");
  expect(pending.alex[0].text).toContain("Its reports no longer come to you");
});

it("refuses a loop and leaves the parent alone", async () => {
  const parents: Record<string, string | null> = { child: "alex", alex: null };
  const { harness, update, send } = await host(parents, {});
  await expect(harness.callRpc("thread_reparent", { threadId: "alex", parentThreadId: "child", via: "drag" })).rejects.toThrow(/can't go under itself/);
  await expect(harness.callRpc("thread_reparent", { threadId: "alex", parentThreadId: "alex", via: "drag" })).rejects.toThrow(/can't go under itself/);
  expect(update).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("does nothing when the parent is already that thread", async () => {
  const { harness, update, send } = await host({ child: "alex", alex: null }, {});
  expect(await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: "alex", via: "drag" })).toEqual({ changed: false });
  expect(update).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
