import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import plugin from "./server";

type Status = "idle" | "active";
type Note = { text: string; parentId: string | null };

/** A host with threads `child`, `alex` and `sam`; `parents`, `sections` and `statuses` can change mid-test. */
async function host(parents: Record<string, string | null>, statuses: Record<string, Status> = {}, sections: Record<string, string | null> = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow" });
  await plugin(bb);
  const titles: Record<string, string> = { child: "Fix login", alex: "Billing", sam: "Release" };
  const thread = (threadId: string) =>
    makeThreadResponse({ id: threadId, title: titles[threadId], parentThreadId: parents[threadId] ?? null, status: statuses[threadId] ?? "idle", sectionId: sections[threadId] ?? "sec_a" });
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
    if (sectionId !== undefined) sections[threadId] = sectionId;
    return thread(threadId);
  });
  harness.sdk.stub("threads.update", update);
  const send = vi.fn(async (_args: { threadId: string; mode: string; input: { text: string }[] }) => ({ ok: true as const, delivery: "sent" as const }));
  harness.sdk.stub("threads.send", send);
  const notes = async () => (await bb.storage.kv.get<Record<string, Note>>("familyNotes")) ?? {};
  return { bb, harness, update, send, thread, notes };
}

it("makes an idle thread a child without waking it, and steers the note into its next turn", async () => {
  const parents: Record<string, string | null> = { child: null, alex: null };
  const statuses: Record<string, Status> = { child: "idle", alex: "active" };
  const { harness, update, send, thread, notes } = await host(parents, statuses);

  expect(await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: "alex", via: "drag" })).toEqual({ changed: true });
  expect(update).toHaveBeenCalledWith({ threadId: "child", parentThreadId: "alex", sectionId: "sec_a" });
  // bb tells the parent itself; the idle child is not woken: its note waits.
  expect(send).not.toHaveBeenCalled();
  expect((await notes()).child.text).toContain("now a child thread of «Billing» (alex)");

  // Some other thread's turn changes nothing for it.
  await harness.emitThreadEvent("thread.active", { thread: thread("alex") });
  // Its own next turn starts (the user wrote to it): the note goes into that turn.
  statuses.child = "active";
  await harness.emitThreadEvent("thread.active", { thread: thread("child") });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0]).toMatchObject({ threadId: "child", mode: "steer" });
  expect(send.mock.calls[0][0].input[0].text).toContain("Report to it from now on");
  await vi.waitFor(async () => expect(await notes()).toEqual({}));
});

it("a running child hears at once", async () => {
  const { harness, send, notes } = await host({ child: null, alex: null }, { child: "active" });
  await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: "alex", via: "drag" });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({ threadId: "child", mode: "steer" });
  expect(await notes()).toEqual({});
});

it("takes back a note bb queued instead of steering, so it can't start a turn later", async () => {
  const { harness, send, notes } = await host({ child: null, alex: null }, { child: "active" });
  send.mockResolvedValueOnce({ ok: true, delivery: "queued", queuedMessage: { id: "q1" } } as never);
  const remove = vi.fn(async () => ({ ok: true }));
  harness.sdk.stub("threads.queuedMessages.delete", remove);
  await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: "alex", via: "drag" });
  expect(remove).toHaveBeenCalledWith({ threadId: "child", queuedMessageId: "q1" });
  expect(Object.keys(await notes())).toEqual(["child"]);
});

it("detaches a child into a section in one update, and keeps its own section on an empty-space drop", async () => {
  const sections: Record<string, string | null> = { child: "sec_a", alex: "sec_parent" };
  const parents: Record<string, string | null> = { child: "alex", alex: null };
  const { bb, harness, update, send, notes } = await host(parents, {}, sections);

  expect(await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: null, sectionId: "sec_b", via: "drag" })).toEqual({ changed: true });
  expect(update).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith({ threadId: "child", parentThreadId: null, sectionId: "sec_b" });
  expect(send).not.toHaveBeenCalled();
  expect((await notes()).child.text).toContain("no longer a child thread of «Billing»");
  expect((await bb.storage.kv.get<{ to: string }[]>("moveLog"))?.at(-1)).toMatchObject({ threadId: "child", from: "sec_a", to: "sec_b", via: "drag" });

  // Back under alex, then out onto empty space: bb would copy alex's section; it keeps its own.
  await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: "alex", via: "drag" });
  await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: null, via: "drag" });
  expect(update).toHaveBeenLastCalledWith({ threadId: "child", parentThreadId: null, sectionId: "sec_b" });
});

it("drops a note that is no longer true instead of sending it", async () => {
  const parents: Record<string, string | null> = { child: null, alex: null };
  const statuses: Record<string, Status> = {};
  const { harness, send, thread, notes } = await host(parents, statuses);
  await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: "alex", via: "drag" });
  parents.child = "sam"; // changed elsewhere, e.g. bb thread update
  statuses.child = "active";
  await harness.emitThreadEvent("thread.active", { thread: thread("child") });
  await vi.waitFor(async () => expect(await notes()).toEqual({}));
  expect(send).not.toHaveBeenCalled();
});

it("refuses a loop and leaves the parent alone", async () => {
  const { harness, update, send } = await host({ child: "alex", alex: null });
  await expect(harness.callRpc("thread_reparent", { threadId: "alex", parentThreadId: "child", via: "drag" })).rejects.toThrow(/can't go under itself/);
  await expect(harness.callRpc("thread_reparent", { threadId: "alex", parentThreadId: "alex", via: "drag" })).rejects.toThrow(/can't go under itself/);
  expect(update).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("does nothing when the parent is already that thread", async () => {
  const { harness, update, send } = await host({ child: "alex", alex: null });
  expect(await harness.callRpc("thread_reparent", { threadId: "child", parentThreadId: "alex", via: "drag" })).toEqual({ changed: false });
  expect(update).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
