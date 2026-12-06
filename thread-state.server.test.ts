import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import plugin from "./server";

// thread_state's optional rows, keys and reason are for other plugins that read the call from the
// thread's events. A bad value in one of them must never cost the agent its state.
it("thread_state records the state with valid or bad optional fields", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow", settings: { declaredState: true } });
  await plugin(bb);
  const valid = await harness.callAgentTool(
    "thread_state",
    { state: "needs_you", note: "Refund?", rows: ["R1"], keys: ["pr:acme/web-app#12"], reason: "No rule covers refunds" },
    { threadId: "t1" },
  );
  expect(JSON.stringify(valid)).toContain("Recorded: needs_you");
  const bad = await harness.callAgentTool("thread_state", { state: "needs_you", rows: [7] }, { threadId: "t2" });
  expect(JSON.stringify(bad)).toContain("Recorded: needs_you");
  expect(Object.keys((await bb.storage.kv.get<Record<string, number>>("awaiting")) ?? {}).sort()).toEqual(["t1", "t2"]);
});
