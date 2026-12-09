import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import plugin from "./server";

const SNOOZED = "sec_snoozed";

/** A host with these threads; `sections` changes as the plugin moves them. `snoozes` is stored before the plugin starts. */
async function host(sections: Record<string, string | null>, parents: Record<string, string | null>, snoozes?: object) {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow" });
  if (snoozes) await bb.storage.kv.set("snoozes", snoozes);
  const thread = (threadId: string) => makeThreadResponse({ id: threadId, parentThreadId: parents[threadId] ?? null, sectionId: sections[threadId] ?? null });
  harness.sdk.stub("threads.get", async ({ threadId }: { threadId: string }) => thread(threadId));
  harness.sdk.stub("threads.list", async ({ offset }: { offset: number }) => (offset > 0 ? [] : Object.keys(sections).map(thread)));
  harness.sdk.stub("threads.update", async ({ threadId, sectionId }: { threadId: string; sectionId?: string | null }) => {
    if (sectionId !== undefined) sections[threadId] = sectionId;
    return thread(threadId);
  });
  harness.sdk.stub("threadSections.list", async () => [
    { id: "sec_errors", name: "errors" },
    { id: "sec_infra", name: "infra" },
    { id: SNOOZED, name: "😴 Snoozed" },
  ]);
  await plugin(bb);
  return { bb, harness };
}

it("a snoozed mother takes her children along and brings them back when she wakes", async () => {
  const sections: Record<string, string | null> = { mother: "sec_errors", review: "sec_errors", other: "sec_infra", nested: null, stranger: "sec_errors" };
  const parents = { review: "mother", other: "mother", nested: "review" };
  const { bb, harness } = await host(sections, parents);

  await harness.callRpc("snooze", { threadId: "mother", when: "2h", note: null });
  expect(sections).toEqual({ mother: SNOOZED, review: SNOOZED, other: SNOOZED, nested: SNOOZED, stranger: "sec_errors" });
  // The children have no timer of their own; the sidebar sees them as snoozed with the mother.
  const own = (await bb.storage.kv.get<Record<string, unknown>>("snoozes")) ?? {};
  expect(Object.keys(own)).toEqual(["mother"]);
  const state = (await harness.callRpc("state_get", null)) as { snoozes: Record<string, { withThreadId?: string }> };
  expect(state.snoozes.review?.withThreadId).toBe("mother");
  expect(state.snoozes.nested?.withThreadId).toBe("mother");

  expect(await harness.callRpc("unsnooze", { threadId: "mother" })).toEqual({ removed: true });
  // Each back in its own section; the grandchild without one goes where its parent went.
  expect(sections).toEqual({ mother: "sec_errors", review: "sec_errors", other: "sec_infra", nested: "sec_errors", stranger: "sec_errors" });
  expect(await bb.storage.kv.get("snoozeFollowers")).toEqual({});
});

it("at start, children left outside under an already snoozed mother are brought into Snoozed", async () => {
  const sections: Record<string, string | null> = { mother: SNOOZED, a: "sec_errors", b: "sec_errors" };
  const { bb } = await host(sections, { a: "mother", b: "mother" }, { mother: { until: Date.now() + 3_600_000, note: null, fromSectionId: "sec_errors", snoozedAt: 1 } });
  await expect.poll(() => sections.b).toBe(SNOOZED);
  expect(sections).toEqual({ mother: SNOOZED, a: SNOOZED, b: SNOOZED });
  expect(Object.keys((await bb.storage.kv.get<object>("snoozeFollowers")) ?? {}).sort()).toEqual(["a", "b"]);
});
