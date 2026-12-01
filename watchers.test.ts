// The CI and run watchers on top of a real hub and a fake gh and bb: what a
// thread is told, and when.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createGitHub, createQuota, createReads, type Runner } from "./github.ts";
import { createHub, type Interest } from "./pr-hub.ts";
import { createWatchers } from "./watchers.ts";

const REPO = "acme/web-app";
const HEAD = "abc1234def";
const RESET = () => new Date(Date.now() + 30 * 60_000).toISOString();
const failure = (stderr: string) => ({ stdout: "", stderr, error: Object.assign(new Error("exit 1"), { code: 1 }) });
const ok = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: "", error: null });

type World = {
  prState?: "OPEN" | "MERGED" | "CLOSED" | null; // null: no such PR
  branchPr?: { number: number; state: string } | null | "rate-limited";
  /** The shared PR read fails (not a rate limit): the PR is unreadable this cycle. */
  lightFails?: boolean;
  /** lint-early: Lint failed while the required gate still runs; lint-build-early: then Build too. */
  checks?: "green" | "lint-failed" | "lint-early" | "lint-build-early";
  /** The PR's head commit (default HEAD). */
  head?: string;
  run?: { status: string; conclusion: string | null; failed: number } | null;
};

function fakeGh(world: World) {
  const calls: string[][] = [];
  const runner: Runner = async (args) => {
    calls.push(args);
    const query = args[1] === "graphql" ? args[3]!.slice("query=".length) : "";
    const rate = { rateLimit: { remaining: 4000, resetAt: RESET() } };
    if (query.includes("open: pullRequests")) {
      if (world.branchPr === "rate-limited") return failure("GraphQL: API rate limit already exceeded for user ID 1.");
      const nodes = world.branchPr ? [world.branchPr] : [];
      return ok({ data: { ...rate, repository: { open: { nodes: nodes.filter((pr) => pr.state === "OPEN") }, any: { nodes } } } });
    }
    if (query.includes("{ state title createdAt }")) {
      return ok({ data: { ...rate, repository: { pullRequest: world.prState ? { state: world.prState, title: "Fix login", createdAt: "2026-11-10T09:00:00Z" } : null } } });
    }
    if (query.includes("viewer { login }")) {
      if (world.lightFails) return failure("gh: Something went wrong while executing your query (HTTP 502)");
      const data: Record<string, unknown> = { ...rate, viewer: { login: "sam" } };
      const errors: Array<{ message: string }> = [];
      if (query.includes("p12:")) {
        const pairs = world.checks === "lint-build-early" ? [["SUCCESS", 200], ["IN_PROGRESS", 299], ["FAILURE", 2]] : world.checks === "lint-failed" || world.checks === "lint-early" ? [["SUCCESS", 200], ["IN_PROGRESS", 300], ["FAILURE", 1]] : [["SUCCESS", 552]];
        data.r0 = world.prState
          ? {
              p12: {
                number: 12, title: "Fix login", url: `https://github.com/${REPO}/pull/12`, state: world.prState, isDraft: false, mergeable: "MERGEABLE", reviewDecision: null,
                baseRefName: "main", headRefName: "fix-login", headRefOid: world.head ?? HEAD, mergedAt: null,
                commits: { nodes: [{ commit: { oid: world.head ?? HEAD, statusCheckRollup: { state: "PENDING", contexts: { checkRunCountsByState: pairs.map(([state, count]) => ({ state, count })), statusContextCountsByState: [] } } } }] },
              },
            }
          : { p12: null };
        if (!world.prState) errors.push({ message: "Could not resolve to a PullRequest with the number of 12." });
      }
      if (query.includes("w0:")) {
        data.w0 = world.run
          ? { url: `https://github.com/${REPO}/actions/runs/77`, checkSuite: { status: world.run.status, conclusion: world.run.conclusion, failed: { totalCount: world.run.failed, nodes: Array.from({ length: Math.min(20, world.run.failed) }, (_, i) => ({ name: `job ${i + 1}`, conclusion: "FAILURE" })) } } }
          : null;
      }
      return { ...ok({ data, errors }), ...(errors.length > 0 ? { error: Object.assign(new Error("exit 1"), { code: 1 }) } : {}) };
    }
    if (query.includes("checkSuites(first")) {
      const lint = world.checks === "lint-failed";
      const both = world.checks === "lint-build-early";
      const early = world.checks === "lint-early" || both;
      const gate = lint
        ? { name: "Merge Gate", status: "COMPLETED", conclusion: "FAILURE", startedAt: new Date().toISOString(), detailsUrl: `https://github.com/${REPO}/actions/runs/7/job/8` }
        : early
          ? { name: "Merge Gate", status: "IN_PROGRESS", conclusion: null, startedAt: new Date().toISOString(), detailsUrl: null }
          : { name: "Merge Gate", status: "COMPLETED", conclusion: "SUCCESS", startedAt: new Date().toISOString(), detailsUrl: null };
      const pairs = both ? [["SUCCESS", 200], ["IN_PROGRESS", 299], ["FAILURE", 2]] : lint || early ? [["SUCCESS", 200], ["IN_PROGRESS", 300], ["FAILURE", 1]] : [["SUCCESS", 552]];
      const failedNodes = lint
        ? [{ name: "Lint", conclusion: "FAILURE", detailsUrl: `https://github.com/${REPO}/actions/runs/7/job/9` }, { name: "Merge Gate", conclusion: "FAILURE", detailsUrl: `https://github.com/${REPO}/actions/runs/7/job/8` }]
        : early
          ? [{ name: "Lint", conclusion: "FAILURE", detailsUrl: `https://github.com/${REPO}/actions/runs/7/job/9` }, ...(both ? [{ name: "Build", conclusion: "FAILURE", detailsUrl: `https://github.com/${REPO}/actions/runs/7/job/10` }] : [])]
          : [];
      return ok({
        data: {
          ...rate,
          r: {
            d12: {
              isDraft: false,
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: world.head ?? HEAD,
                      statusCheckRollup: { contexts: { checkRunCountsByState: pairs.map(([state, count]) => ({ state, count })), statusContextCountsByState: [] } },
                      status: { contexts: [] },
                      checkSuites: {
                        totalCount: 1,
                        nodes: [
                          {
                            databaseId: 1,
                            failed: { totalCount: failedNodes.length, nodes: failedNodes },
                            q0: { nodes: [gate] },
                          },
                        ],
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      });
    }
    if (args[1]?.includes("/rules/branches/")) return ok([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "Merge Gate" }] } }]);
    if (/\/branches\/main$/.test(args[1] ?? "")) return ok({ protected: true, protection: { required_status_checks: { enforcement_level: "off", contexts: [], checks: [] } } });
    if (args[0] === "run" && args.includes("--json")) {
      return world.run ? ok({ status: world.run.status.toLowerCase(), conclusion: world.run.conclusion, name: "Deploy", displayTitle: "Release 3", url: `https://github.com/${REPO}/actions/runs/77` }) : failure("gh: run not found (HTTP 404)");
    }
    if (args[1] === "--allow-escape-sequences") return failure("gh: Not Found (HTTP 404)");
    if (args[0] === "run" && args.includes("--log-failed")) return failure("gh: no failed jobs");
    if (args[1] === "rate_limit") return ok([0, 0]);
    return failure(`unexpected gh ${args.join(" ")}`);
  };
  return { runner, calls };
}

function fakeBb(threadStatus = "idle", kv = new Map<string, unknown>()) {
  const sent: Array<{ threadId: string; text: string }> = [];
  const bb = {
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    storage: { kv: { get: async (key: string) => kv.get(key) ?? null, set: async (key: string, value: unknown) => void kv.set(key, structuredClone(value)) } },
    events: { on: () => undefined },
    background: { schedule: () => undefined, service: () => undefined },
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({ id: threadId, status: threadStatus, archivedAt: null, projectId: "p1", environmentId: "e1", parentThreadId: null, updatedAt: Date.now() }),
        send: async ({ threadId, input }: { threadId: string; input: Array<{ text: string }> }) => {
          sent.push({ threadId, text: input[0]!.text });
          return { delivery: "sent" };
        },
        list: async () => [],
        output: async () => ({ output: "" }),
      },
      environments: { get: async () => ({ branchName: "fix-login" }) },
      projects: { get: async () => ({ name: "web-app", gitRemoteUrl: `git@github.com:${REPO}.git` }), list: async () => [] },
    },
  };
  return { bb: bb as never, kv, sent };
}

/** `stored`: the plugin storage of an earlier setup, as after a plugin reload. */
function setup(world: World, threadStatus = "idle", stored?: Map<string, unknown>) {
  let clock = Date.now();
  const { runner, calls } = fakeGh(world);
  const { bb, kv, sent } = fakeBb(threadStatus, stored);
  const github = createGitHub(createQuota(() => clock), runner);
  const reads = createReads(github);
  let interest: () => Promise<Interest> = async () => ({ prs: [], runs: [], urgent: false });
  const hub = createHub(bb, github, reads, () => interest());
  const watchers = createWatchers(bb, reads, hub, {}, async () => false, () => undefined);
  interest = async () => ({ ...(await watchers.interest()), urgent: true });
  const advance = (ms: number) => void (clock += ms);
  return { hub, watchers, github, calls, kv, sent, advance };
}

test("wait_for_ci on a branch whose PR merged says it is already merged", async () => {
  const { watchers } = setup({ branchPr: { number: 12, state: "MERGED" }, prState: "MERGED" });
  await assert.rejects(watchers.watchCi("t1", {}), /acme\/web-app#12 is already merged \("Fix login", opened 2026-11-10\)/);
});

test("wait_for_ci on a branch without any PR", async () => {
  const { watchers } = setup({ branchPr: null });
  await assert.rejects(watchers.watchCi("t1", {}), /No open PR for branch fix-login/);
});

test("wait_for_ci while GitHub refuses for rate limits says so, never \"No open PR\"", async () => {
  const { watchers } = setup({ branchPr: "rate-limited" });
  await assert.rejects(watchers.watchCi("t1", {}), (error: Error) => /rate limit/i.test(error.message) && !/No open PR/.test(error.message));
});

test("green: the thread is told once and a checks watch ends", async () => {
  const { hub, watchers, sent, kv } = setup({ prState: "OPEN", checks: "green" });
  await watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  await hub.cycle();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /^\[ci watcher\] ✅ CI is green on web-app#12 \(abc1234\): required checks passed \(Merge Gate\)/);
  assert.deepEqual(kv.get("ciWatches"), {});
  await hub.cycle();
  assert.equal(sent.length, 1);
});

test("the required gate fails while others run: told at once, with its job's log or why there is none", async () => {
  const { hub, watchers, sent, calls } = setup({ prState: "OPEN", checks: "lint-failed" });
  await watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  await hub.cycle();
  assert.match(sent[0]!.text, /❌ CI failed on web-app#12 \(abc1234\): Merge Gate\. Optional checks failed \(not required\): Lint\. 300 checks still running\.\n\(Log not available: .*Not Found/);
  assert.ok(calls.some((args) => args.join(" ") === `api --allow-escape-sequences repos/${REPO}/actions/jobs/8/logs`));
});

test("early failure: a job fails while the gate runs: told at once with the job's own log; a 'both' watch keeps listening for reviews", async () => {
  const { hub, watchers, sent, calls, kv } = setup({ prState: "OPEN", checks: "lint-early" });
  await watchers.watchCi("t1", { pr: 12, watchFor: "both" });
  await hub.cycle();
  assert.match(sent[0]!.text, /^\[ci watcher\] Early failure on web-app#12 at abc1234: Lint failed; Merge Gate not finished\. Fix and push, or call wait_for_ci again: it wakes only on new failures \(early_failure: false waits for the verdict\)\.\n\(Log not available: .*Not Found/);
  assert.ok(calls.some((args) => args.join(" ") === `api --allow-escape-sequences repos/${REPO}/actions/jobs/9/logs`));
  const [stored] = Object.values(kv.get("ciWatches") as Record<string, { watchFor: string; quiet?: boolean }>);
  assert.deepEqual([stored!.watchFor, stored!.quiet], ["reviews", true]);
});

test("called again after an early failure, also after a plugin reload: no wake on the old failure, a wake on a later one; a push clears", async () => {
  const world: World = { prState: "OPEN", checks: "lint-early" };
  const first = setup(world);
  await first.watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  await first.hub.cycle();
  assert.match(first.sent[0]!.text, /Early failure on web-app#12 at abc1234: Lint failed;/);
  const records = () => Object.values(first.kv.get("ciReported") as Record<string, { headSha: string; checks: string[] }>);
  assert.deepEqual(records().map((record) => [record.headSha, record.checks.length]), [[HEAD, 1]]);
  // A plugin reload: a new hub and watchers on the same storage. Its first read of the PR reads the details again.
  const reloaded = setup(world, "idle", first.kv);
  await reloaded.watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  await reloaded.hub.cycle();
  assert.ok(reloaded.calls.some((args) => args[1] === "graphql" && args[3]!.includes("checkSuites(first")), "the reloaded hub read Lint's failure again");
  assert.equal(reloaded.sent.length, 0);
  assert.equal(Object.keys(reloaded.kv.get("ciWatches") as object).length, 1);
  // Build fails later on the same head: wake, naming only Build, with Build's log.
  world.checks = "lint-build-early";
  await reloaded.hub.cycle();
  assert.match(reloaded.sent[0]!.text, /Early failure on web-app#12 at abc1234: Build failed; Merge Gate not finished\./);
  assert.ok(reloaded.calls.some((args) => args.join(" ") === `api --allow-escape-sequences repos/${REPO}/actions/jobs/10/logs`));
  // A push: what was reported on the old head is dropped, and the new head's failure wakes again.
  world.head = "fff0000aaa";
  world.checks = "lint-early";
  await reloaded.watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  await reloaded.hub.cycle();
  assert.match(reloaded.sent[1]!.text, /Early failure on web-app#12 at fff0000: Lint failed;/);
  assert.deepEqual(records().map((record) => record.headSha), ["fff0000aaa"]);
});

test("a 'both' watch: what it reported early is kept at once, so a new call on the same head (also after a reload) stays quiet on it", async () => {
  const world: World = { prState: "OPEN", checks: "lint-early" };
  const first = setup(world);
  await first.watchers.watchCi("t1", { pr: 12 });
  await first.hub.cycle();
  assert.match(first.sent[0]!.text, /Early failure on web-app#12 at abc1234: Lint failed;/);
  // Still listening for reviews, and the record is already stored.
  const [live] = Object.values(first.kv.get("ciWatches") as Record<string, { watchFor: string; quiet?: boolean }>);
  assert.deepEqual([live!.watchFor, live!.quiet], ["reviews", true]);
  assert.equal(Object.keys(first.kv.get("ciReported") as object).length, 1);
  // Called again, replacing the quiet watch; then a fresh hub reads Lint's failure again.
  await first.watchers.watchCi("t1", { pr: 12 });
  const reloaded = setup(world, "idle", first.kv);
  await reloaded.hub.cycle();
  assert.ok(reloaded.calls.some((args) => args[1] === "graphql" && args[3]!.includes("checkSuites(first")));
  assert.equal(reloaded.sent.length, 0);
  // Without the stored record, the replaced watch's own list still counts.
  first.kv.set("ciReported", {});
  await reloaded.watchers.watchCi("t1", { pr: 12 });
  const again = setup(world, "idle", first.kv);
  await again.hub.cycle();
  assert.equal(again.sent.length, 0);
});

test("a closed PR drops what was reported on it", async () => {
  const world: World = { prState: "OPEN", checks: "lint-early" };
  const { hub, watchers, kv } = setup(world);
  await watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  await hub.cycle();
  assert.equal(Object.keys(kv.get("ciReported") as object).length, 1);
  await watchers.watchCi("t1", { pr: 12, watchFor: "both" });
  world.prState = "CLOSED";
  await hub.cycle();
  assert.deepEqual(kv.get("ciReported"), {});
});

test("early_failure false: a job failing while the gate runs tells nothing", async () => {
  const { hub, watchers, sent, kv } = setup({ prState: "OPEN", checks: "lint-early" });
  await watchers.watchCi("t1", { pr: 12, watchFor: "checks", earlyFailure: false });
  await hub.cycle();
  assert.equal(sent.length, 0);
  assert.equal(Object.keys(kv.get("ciWatches") as object).length, 1);
});

test("a working thread is left alone until it goes idle", async () => {
  const { hub, watchers, sent, kv } = setup({ prState: "OPEN", checks: "green" }, "active");
  await watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  await hub.cycle();
  assert.equal(sent.length, 0);
  assert.equal(Object.keys(kv.get("ciWatches") as object).length, 1);
});

test("registered while paused, then the PR turns out not to exist: the thread is told and the watch ends", async () => {
  const { hub, watchers, github, sent, kv, advance, calls } = setup({ prState: null });
  github.quota.record(900, Date.now() + 60_000);
  const watch = await watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  assert.equal(watch.pr, 12);
  await hub.cycle();
  assert.equal(calls.length, 0); // paused: nothing read
  assert.equal(sent.length, 0);
  advance(2 * 60_000);
  await hub.cycle();
  assert.match(sent[0]!.text, /acme\/web-app#12 doesn't exist or isn't accessible; stopped watching/);
  assert.deepEqual(kv.get("ciWatches"), {});
});

test("a PR that can't be read for 3 hours: the thread is told once why the watch ended", async () => {
  const world: World = { prState: "OPEN", checks: "green" };
  const { hub, watchers, sent, kv } = setup(world);
  await watchers.watchCi("t1", { pr: 12, watchFor: "checks" });
  world.lightFails = true;
  await hub.cycle();
  assert.equal(sent.length, 0); // one failed read: try again next cycle
  const watches = kv.get("ciWatches") as Record<string, { since: number }>;
  for (const watch of Object.values(watches)) watch.since = Date.now() - 4 * 60 * 60_000;
  kv.set("ciWatches", watches);
  await hub.cycle();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /^\[ci watcher\] Stopped watching acme\/web-app#12: GitHub's reads of it failed for 3 hours/);
  assert.deepEqual(kv.get("ciWatches"), {});
  await hub.cycle();
  assert.equal(sent.length, 1);
});

test("run watch: a failed run names its failed jobs and how many more", async () => {
  const world: World = { run: { status: "IN_PROGRESS", conclusion: null, failed: 0 } };
  const { hub, watchers, sent } = setup(world);
  await watchers.watchRun("t1", 77, REPO);
  world.run = { status: "COMPLETED", conclusion: "FAILURE", failed: 23 };
  await hub.cycle();
  assert.match(sent[0]!.text, /^\[run watcher\] ❌ web-app · Deploy \(Release 3\) finished: failure\. Failed: job 1, [^]*job 20 and 3 more\./);
});

test("run watch registered while paused for a run that does not exist: told at the first read", async () => {
  const { hub, watchers, github, sent, advance } = setup({ run: null });
  github.quota.record(900, Date.now() + 60_000);
  await watchers.watchRun("t1", 77, REPO);
  advance(2 * 60_000);
  await hub.cycle();
  assert.match(sent[0]!.text, /Run 77 in acme\/web-app doesn't exist or isn't accessible; stopped watching\./);
});
