import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFakePluginHost, makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import plugin from "./server";
import { DEFAULT_DONKEY_PROMPT, DEFAULT_STATUS_PROMPT, DEFAULT_ULTRASTATUS_PROMPT, defaultRevisePrompt, donkeyPrompt } from "./status-prompt";

// `bb jb-flow preset <name>` backs the /bb-status, /bb-ultrastatus, /bb-donkey and /bb-revise
// skills. It must print exactly what the button sends into the same thread.

async function boot(options: { settings?: Record<string, string>; children?: boolean; board?: string | null; providerId?: string } = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow", settings: options.settings ?? {} });
  await plugin(bb);
  const sent: string[] = [];
  harness.sdk.stub("threads.list", async () => [
    makeThreadResponse({ id: "t1", title: "Ship the billing page" }),
    ...(options.children ? [makeThreadResponse({ id: "c1", parentThreadId: "t1", title: "Fix the invoice test" })] : []),
  ]);
  harness.sdk.stub("threads.get", async ({ threadId }: { threadId: string }) =>
    makeThreadResponse({ id: threadId, providerId: options.providerId ?? "claude-code" }),
  );
  harness.sdk.stub("threads.events.list", async () => []);
  harness.sdk.stub("plugins.callRpc", async () => {
    if (!options.board) throw new Error("genui is not installed");
    return { versions: [{ id: "v1", title: options.board, at: Date.now() - 1000 }] };
  });
  harness.sdk.stub("threads.send", async ({ input }: { input: Array<{ text: string }> }) => {
    sent.push(input[0]!.text);
    return { delivery: "sent" };
  });
  /** What the chat's buttons send (live-activity.tsx), read off threads.send. */
  const button = async (name: "status" | "ultrastatus" | "revise") => {
    if (name === "revise") await harness.callRpc("thread_revise_request", { threadId: "t1" });
    else await harness.callRpc("thread_status_request", { threadId: "t1", kind: name === "ultrastatus" ? "ultra" : "status", board: name === "ultrastatus" ? "update" : undefined, inChat: true });
    return sent.at(-1)!;
  };
  const preset = async (...argv: string[]) => harness.runCli(["preset", ...argv], { threadId: "t1" });
  return { button, preset };
}

/** The heard-ago time in a child's row moves between the two calls; compare without it. */
const steady = (text: string) => text.replace(/heard [^·\n]* ago/g, "heard … ago");

it("prints the built-in prompts the buttons send, for the thread that asks", async () => {
  const { button, preset } = await boot();
  for (const name of ["status", "ultrastatus", "revise"] as const) {
    const result = await preset(name, "--self");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(await button(name));
  }
  expect((await preset("status", "--self")).stdout).toBe(DEFAULT_STATUS_PROMPT);
  expect((await preset("ultrastatus", "--self")).stdout.startsWith(DEFAULT_ULTRASTATUS_PROMPT)).toBe(true);
  // The chat's Ultrastatus puts the report on the status board as an update.
  expect((await preset("ultrastatus", "--self")).stdout).toContain('`mode: "update"`');
  expect((await preset("revise", "--self")).stdout).toBe(defaultRevisePrompt("codex"));
  // The Donkey button sends donkeyPrompt(setting) from the client.
  expect((await preset("donkey", "--self")).stdout).toBe(DEFAULT_DONKEY_PROMPT);
  // A thread id works as well as --self.
  expect((await preset("status", "t1")).stdout).toBe(DEFAULT_STATUS_PROMPT);
});

it("uses the user's own prompts from the settings", async () => {
  const settings = {
    statusPrompt: "My status, please.",
    ultrastatusPrompt: "My ultrastatus, please.",
    donkeyPrompt: "Explain it simply.",
    revisePrompt: "Get a second opinion.",
  };
  const { button, preset } = await boot({ settings });
  for (const name of ["status", "ultrastatus", "revise"] as const) expect((await preset(name, "--self")).stdout).toBe(await button(name));
  expect((await preset("status", "--self")).stdout).toBe("My status, please.");
  expect((await preset("ultrastatus", "--self")).stdout.startsWith("My ultrastatus, please.\n\n---")).toBe(true);
  expect((await preset("revise", "--self")).stdout).toBe("Get a second opinion.");
  expect((await preset("donkey", "--self")).stdout).toBe(donkeyPrompt(settings.donkeyPrompt));
});

it("adds the child threads and the status board, as the buttons do", async () => {
  const { button, preset } = await boot({ children: true, board: "Billing page" });
  for (const name of ["status", "ultrastatus"] as const) {
    const text = (await preset(name, "--self")).stdout;
    expect(steady(text)).toBe(steady(await button(name)));
    expect(text).toContain('c1 "Fix the invoice test"');
  }
  expect((await preset("status", "--self")).stdout).toContain("status board in my side panel («Billing page»)");
});

it("picks the Revise reviewer from the thread's agent", async () => {
  const { button, preset } = await boot({ providerId: "codex" });
  expect((await preset("revise", "--self")).stdout).toBe(defaultRevisePrompt("fable"));
  expect((await preset("revise", "--self")).stdout).toBe(await button("revise"));
});

it("shows the usage for an unknown preset, or outside a thread", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow" });
  await plugin(bb);
  const unknown = await harness.runCli(["preset", "summary", "--self"], { threadId: "t1" });
  expect(unknown.exitCode).toBe(1);
  expect(unknown.stderr).toContain("bb jb-flow preset <status|ultrastatus|donkey|revise>");
  expect((await harness.runCli(["preset", "status", "--self"], {})).exitCode).toBe(1);
  // One thread only: a second selector is not silently ignored.
  expect((await harness.runCli(["preset", "ultrastatus", "--self", "t2"], { threadId: "t1" })).exitCode).toBe(1);
  // A thread bb doesn't know fails for every preset, Donkey included.
  harness.sdk.stub("threads.get", async () => {
    throw new Error("thread not found");
  });
  const missing = await harness.runCli(["preset", "donkey", "thr_missing"], {});
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr).toContain("thread not found");
});

it("hands the preset skills to every thread's agent, each from a skills/ folder", async () => {
  // bb drops the whole configuration (tools too) when it names a skill the plugin lacks.
  const skills = join(dirname(fileURLToPath(import.meta.url)), "skills");
  const folders = readdirSync(skills).filter((name) => existsSync(join(skills, name, "SKILL.md")));
  const { bb, harness } = createFakePluginHost({ pluginId: "jb-flow", agentSkillIds: folders });
  await plugin(bb);
  const config = await harness.resolveAgentConfiguration(makePluginAgentConfigurationContext());
  expect(config.skills).toEqual(expect.arrayContaining(["bb-jb-flow", "bb-status", "bb-ultrastatus", "bb-donkey", "bb-revise"]));
  expect(config.tools.map((tool: { name: string }) => tool.name)).toContain("snooze_thread");
  // Every skill carries the bb- prefix; Claude Code keeps /status for its own command.
  expect(config.skills.every((skill: string) => skill.startsWith("bb-"))).toBe(true);
  expect(config.skills).not.toContain("status");
});

it("refuses a Donkey prompt longer than the button may send", async () => {
  const { preset } = await boot({ settings: { donkeyPrompt: "x".repeat(8001) } });
  const result = await preset("donkey", "--self");
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("at most 8000");
});
