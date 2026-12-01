import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attentionOf,
  checksVerdict,
  countsOf,
  detailNeeded,
  detailQuery,
  lightBatches,
  lightQuery,
  readDetail,
  readLight,
  REQUIRED_RECHECK_MS,
  requiredStates,
  verdictText,
  type PrDetail,
  type PrLight,
} from "./hub-model.ts";

const REQUIRED = ["Build", "Merge Gate"];
const RULES = { names: REQUIRED, classicUnreadable: false };
const NOW = Date.parse("2026-11-11T12:00:00Z");
const DONE = { total: 552, pending: 0, failed: 0, passed: 552 };

function light(over: Partial<PrLight> = {}): PrLight {
  return {
    repo: "acme/web-app",
    number: 12,
    title: "Fix login",
    url: "https://github.com/acme/web-app/pull/12",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: null,
    base: "main",
    head: "fix-login",
    headSha: "abc1234def",
    mergedAt: null,
    counts: DONE,
    feedback: null,
    readAt: NOW,
    ...over,
  };
}

const passed = (name: string, startedAt = NOW - 60_000) => ({ name, state: "passed" as const, startedAt, url: null });

function detail(over: Partial<PrDetail> = {}): PrDetail {
  return {
    headSha: "abc1234def",
    counts: DONE,
    suites: [{ failed: [], failedMore: 0, required: REQUIRED.map((name) => passed(name)) }],
    statuses: [],
    incomplete: false,
    lightCounts: DONE,
    readAt: NOW,
    ...over,
  };
}

test("counts by state: failures, pending and the rest", () => {
  assert.deepEqual(
    countsOf([
      { state: "SUCCESS", count: 445 },
      { state: "SKIPPED", count: 106 },
      { state: "FAILURE", count: 1 },
      { state: "IN_PROGRESS", count: 3 },
      { state: "QUEUED", count: 2 },
      { state: "ERROR", count: 1 },
      { state: "EXPECTED", count: 1 },
    ]),
    { total: 559, pending: 6, failed: 2, passed: 551 },
  );
});

test("green and failed lines", () => {
  const counts = { total: 552, pending: 4, failed: 1, passed: 547 };
  const read = detail({ counts, suites: [{ failed: [], failedMore: 0, required: REQUIRED.map((name) => passed(name)) }, { failed: [{ name: "Docs Preview", conclusion: "failure", url: null }], failedMore: 0, required: [] }] });
  const green = checksVerdict(light({ counts }), read, RULES);
  assert.equal(green.kind, "green");
  assert.equal(
    verdictText(light(), green as Extract<typeof green, { kind: "green" }>),
    "✅ CI is green on web-app#12 (abc1234): required checks passed (Build, Merge Gate); 547 of 552 checks passed. Optional checks failed (not required): Docs Preview. 4 optional checks still running.",
  );
  const failing = { total: 552, pending: 300, failed: 13, passed: 239 };
  const gateFailed = detail({
    counts: failing,
    suites: [{ failed: [{ name: "Lint", conclusion: "failure", url: "u" }, { name: "Merge Gate", conclusion: "failure", url: "g" }], failedMore: 11, required: [passed("Build"), { name: "Merge Gate", state: "failed", startedAt: NOW - 1000, url: "g" }] }],
  });
  const failed = checksVerdict(light({ counts: failing }), gateFailed, RULES);
  assert.equal(
    verdictText(light(), failed as Extract<typeof failed, { kind: "failed" }>),
    "❌ CI failed on web-app#12 (abc1234): Merge Gate. Optional checks failed (not required): Lint and 11 more. 300 checks still running.",
  );
  // An optional job failing while the gate still runs does not fail the PR.
  const gateRunning = detail({ counts: failing, suites: [{ failed: [{ name: "Lint", conclusion: "failure", url: "u" }], failedMore: 0, required: [passed("Build"), { name: "Merge Gate", state: "pending", startedAt: NOW - 1000, url: null }] }] });
  assert.equal(checksVerdict(light({ counts: failing }), gateRunning, RULES).kind, "pending");
});

test("pending lists the check runs that already failed on this head, for an early wake-up: not cancelled, not a gate", () => {
  const running = { total: 552, pending: 300, failed: 5, passed: 247 };
  const gateRunning = { name: "Merge Gate", state: "pending" as const, startedAt: NOW - 1000, url: null };
  const read = detail({
    counts: running,
    suites: [
      {
        failed: [
          { name: "Lint", conclusion: "failure", url: "l" },
          { name: "E2E", conclusion: "timed_out", url: "e" },
          { name: "Setup", conclusion: "startup_failure", url: null },
          { name: "Old build", conclusion: "cancelled", url: "c" },
          { name: "Draft Gate", conclusion: "failure", url: "d" },
        ],
        failedMore: 0,
        required: [passed("Build"), gateRunning],
      },
    ],
  });
  const verdict = checksVerdict(light({ counts: running }), read, RULES, { "Merge Gate": "Draft Gate" });
  assert.equal(verdict.kind, "pending");
  assert.deepEqual(verdict.kind === "pending" && [verdict.failed.map((check) => check.name), verdict.gates], [["Lint", "E2E", "Setup"], ["Merge Gate"]]);
  // Only cancelled: nothing to wake for.
  const cancelled = detail({ counts: running, suites: [{ failed: [{ name: "Old build", conclusion: "cancelled", url: "c" }], failedMore: 0, required: [passed("Build"), gateRunning] }] });
  const quiet = checksVerdict(light({ counts: running }), cancelled, RULES);
  assert.deepEqual(quiet.kind === "pending" && quiet.failed, []);
  // A read of another head, or none this cycle, says nothing about this head's failures.
  const other = checksVerdict(light({ counts: running }), { ...read, headSha: "fff0000aaa" }, RULES);
  assert.deepEqual(other.kind === "pending" && other.failed, []);
  const none = checksVerdict(light({ counts: running }), undefined, RULES);
  assert.deepEqual(none.kind === "pending" && none.failed, []);
  // Required checks unknown: a failed run still wakes the watch.
  const unknown = checksVerdict(light({ counts: running }), read, null);
  assert.deepEqual(unknown.kind === "pending" && [unknown.failed.map((check) => check.name), unknown.gates], [["Lint", "E2E", "Setup", "Draft Gate"], []]);
});

test("the draft line names the stand-in and says the required check runs when the PR is marked ready", () => {
  const counts = { total: 40, pending: 0, failed: 0, passed: 40 };
  const read = detail({ counts, suites: [{ failed: [], failedMore: 0, required: [passed("Build"), passed("Draft Gate")] }] });
  const draft = checksVerdict(light({ counts, isDraft: true }), read, RULES, { "Merge Gate": "Draft Gate" });
  assert.equal(
    draft.kind === "draft" && verdictText(light(), draft),
    "✅ Draft checks passed on web-app#12 (abc1234) (draft PR, Draft Gate in place of Merge Gate): required checks passed (Build, Draft Gate); 40 of 40 checks passed. Merge Gate counts once the PR is marked ready for review.",
  );
});

test("pending says what it waits for", () => {
  const notRead = checksVerdict(light(), undefined, RULES);
  assert.deepEqual(notRead, { kind: "pending", pending: 0, waitingFor: "check details not read this cycle", failed: [], gates: [] });
  const unknown = checksVerdict(light(), detail(), null);
  const allChecks = checksVerdict(light(), detail({ suites: [] }), { names: [], classicUnreadable: true });
  assert.equal(allChecks.kind === "green" && verdictText(light(), allChecks), "✅ CI is green on web-app#12 (abc1234) (required checks not readable; judged on all checks): 552 checks passed.");
  assert.match(unknown.kind === "pending" ? unknown.waitingFor : "", /required checks \(could not read them\)/);
  const queued = checksVerdict(light(), detail({ suites: [{ failed: [], failedMore: 0, required: [passed("Build"), { name: "Merge Gate", state: "pending", startedAt: null, url: null }] }] }), RULES);
  assert.match(queued.kind === "pending" ? queued.waitingFor : "", /^required Merge Gate \(queued or running\)$/);
  assert.equal(checksVerdict(light({ counts: null }), undefined, RULES).kind, "none");
});

test("a required check reported as a commit status counts when no check run has its name", () => {
  const read = detail({ suites: [{ failed: [], failedMore: 0, required: [passed("Build")] }], statuses: [{ name: "Merge Gate", state: "failed", url: "s" }] });
  assert.deepEqual(requiredStates(read, REQUIRED).map((state) => [state.name, state.state]), [["Build", "passed"], ["Merge Gate", "failed"]]);
  assert.equal(checksVerdict(light(), read, RULES).kind, "failed");
});

test("a required check whose newest run is still queued stays pending, whatever order the suites come in", () => {
  const queued = { name: "Merge Gate", state: "pending" as const, startedAt: null, url: null };
  const older = passed("Merge Gate", NOW - 600_000);
  const unstartedPass = { ...passed("Merge Gate"), startedAt: null };
  const suite = (required: PrDetail["suites"][number]["required"]) => ({ failed: [], failedMore: 0, required });
  for (const order of [[queued, older], [older, queued], [queued, unstartedPass], [unstartedPass, queued]]) {
    const read = detail({ suites: [suite([passed("Build")]), ...order.map((run) => suite([run]))] });
    assert.deepEqual(requiredStates(read, REQUIRED).map((state) => state.state), ["passed", "pending"]);
    assert.equal(checksVerdict(light(), read, RULES).kind, "pending");
  }
  // A required commit status still PENDING or EXPECTED is not green either.
  for (const state of ["PENDING", "EXPECTED"]) {
    const answer = {
      isDraft: false,
      commits: { nodes: [{ commit: { oid: "abc1234def", statusCheckRollup: null, status: { contexts: [{ context: "Merge Gate", state, targetUrl: null }] }, checkSuites: { totalCount: 1, nodes: [{ failed: { totalCount: 0, nodes: [] }, q0: { nodes: [{ name: "Build", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-11-11T11:00:00Z", detailsUrl: null }] }, q1: { nodes: [] } }] } } }] },
    };
    const read = readDetail(answer, REQUIRED, light(), NOW)!;
    assert.equal(checksVerdict(light(), read, RULES).kind, "pending", state);
  }
});

test("a detail read of another head, or of a PR marked ready or back to draft since the light read, is not used", () => {
  const answer = { isDraft: false, commits: { nodes: [{ commit: { oid: "other", statusCheckRollup: null, status: null, checkSuites: { totalCount: 0, nodes: [] } } }] } };
  assert.equal(readDetail(answer, REQUIRED, light(), NOW), null);
  const sameHead = { ...answer, commits: { nodes: [{ commit: { ...answer.commits.nodes[0]!.commit, oid: "abc1234def" } }] } };
  assert.notEqual(readDetail(sameHead, REQUIRED, light(), NOW), null);
  assert.equal(readDetail(sameHead, REQUIRED, light({ isDraft: true }), NOW), null);
  assert.equal(checksVerdict(light(), detail({ headSha: "other" }), RULES).kind, "pending");
});

test("detail reads only when they can change the answer", () => {
  // A new failure: explain it, once per head and failure count (sidebar too).
  const failing = light({ counts: { total: 552, pending: 100, failed: 1, passed: 451 } });
  assert.equal(detailNeeded(failing, undefined, false, NOW), true);
  assert.equal(detailNeeded(failing, detail({ lightCounts: failing.counts! }), false, NOW), false);
  // Nobody waits and nothing failed: no detail.
  const running = light({ counts: { total: 552, pending: 100, failed: 0, passed: 452 } });
  assert.equal(detailNeeded(running, undefined, false, NOW), false);
  // Watched: first read at once; then when everything finished, else at most every five minutes.
  assert.equal(detailNeeded(running, undefined, true, NOW), true);
  const earlier = { total: 552, pending: 120, failed: 0, passed: 432 };
  assert.equal(detailNeeded(running, detail({ lightCounts: earlier, readAt: NOW - 60_000 }), true, NOW), false);
  assert.equal(detailNeeded(running, detail({ lightCounts: earlier, readAt: NOW - REQUIRED_RECHECK_MS }), true, NOW), true);
  assert.equal(detailNeeded(light(), detail({ lightCounts: earlier, readAt: NOW - 60_000 }), true, NOW), true);
  // Nothing moved: still read every five minutes while someone waits (a gate created late, a rules read that failed).
  assert.equal(detailNeeded(light(), detail({ readAt: NOW - 60_000 }), true, NOW), false);
  assert.equal(detailNeeded(light(), detail({ readAt: NOW - REQUIRED_RECHECK_MS }), true, NOW), true);
  // A new head: read again.
  assert.equal(detailNeeded(light({ headSha: "new" }), detail(), true, NOW), true);
  assert.equal(detailNeeded(light({ state: "MERGED" }), undefined, true, NOW), false);
});

test("sidebar attention uses the last detail of this head, for display only", () => {
  assert.equal(attentionOf(light(), detail(), RULES), "ready_to_merge");
  const failing = light({ counts: { total: 552, pending: 0, failed: 1, passed: 551 } });
  assert.equal(attentionOf(failing, undefined, RULES), "checks_failed");
  const optional = detail({ suites: [{ failed: [], failedMore: 0, required: REQUIRED.map((name) => passed(name)) }, { failed: [{ name: "Docs Preview", conclusion: "failure", url: null }], failedMore: 0, required: [] }] });
  assert.equal(attentionOf(failing, optional, RULES), "ready_to_merge");
  const gateMissing = detail({ suites: [{ failed: [], failedMore: 0, required: [passed("Build")] }] });
  assert.equal(attentionOf(light(), gateMissing, RULES), "checks_pending");
  assert.equal(attentionOf(light({ state: "MERGED" }), undefined, RULES), "merged");
});

test("light query: all repos and runs in one query, feedback only where asked", () => {
  const query = lightQuery(
    [
      { repo: "acme/web-app", number: 12, feedback: true },
      { repo: "acme/billing-api", number: 4, feedback: false },
    ],
    [{ repo: "acme/web-app", runId: 99 }],
  );
  assert.match(query, /rateLimit \{ remaining resetAt \}/);
  assert.match(query, /r0: repository\(owner: "acme", name: "web-app"\) \{ p12: pullRequest\(number: 12\) \{[^]*reviews\(last: 30\)/);
  assert.doesNotMatch(query.split("r1:")[1]!, /reviews\(/);
  assert.match(query, /contexts\(first: 0\)/);
  assert.match(query, /w0: resource\(url: "https:\/\/github.com\/acme\/web-app\/actions\/runs\/99"\)/);
  assert.match(detailQuery("acme/web-app", [12], REQUIRED), /q1: checkRuns\(first: 5, filterBy: \{checkType: LATEST, checkName: "Merge Gate"\}\) \{ nodes \{ name status conclusion startedAt detailsUrl \} \}/);
});

test("light batches: 60 PRs and 60 runs per query", () => {
  const prs = Array.from({ length: 61 }, (_, i) => ({ repo: "acme/web-app", number: i + 1, feedback: false }));
  const runs = Array.from({ length: 130 }, (_, i) => ({ repo: "acme/web-app", runId: i + 1 }));
  assert.deepEqual(lightBatches(prs, runs).map((batch) => [batch.prs.length, batch.runs.length]), [[60, 60], [1, 60], [0, 10]]);
  assert.deepEqual(lightBatches([], []), []);
});

test("reading answers: PRs, runs, and a PR GitHub could not resolve", () => {
  const counts = (pairs: Array<[string, number]>) => pairs.map(([state, count]) => ({ state, count }));
  const answer = {
    viewer: { login: "sam" },
    r0: {
      p12: {
        number: 12, title: "Fix", url: "u", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: null, baseRefName: "main", headRefName: "fix", headRefOid: "abc", mergedAt: null,
        commits: { nodes: [{ commit: { oid: "abc", statusCheckRollup: { state: "PENDING", contexts: { checkRunCountsByState: counts([["SUCCESS", 3], ["IN_PROGRESS", 1]]), statusContextCountsByState: [] } } } }] },
        reviews: { nodes: [{ author: { login: "alex" }, state: "APPROVED", body: "", submittedAt: "2026-11-11T12:00:00Z" }] },
        comments: { nodes: [] },
      },
      p13: null,
    },
    w0: { url: "run-url", checkSuite: { status: "COMPLETED", conclusion: "FAILURE", failed: { totalCount: 21, nodes: [{ name: "deploy", conclusion: "FAILURE" }] } } },
  };
  const read = readLight(answer, [{ repo: "acme/web-app", number: 12, feedback: true }, { repo: "acme/web-app", number: 13, feedback: false }], [{ repo: "acme/web-app", runId: 7 }], NOW);
  assert.equal(read.login, "sam");
  assert.deepEqual(read.prs.get("acme/web-app#12")?.counts, { total: 4, pending: 1, failed: 0, passed: 3 });
  assert.equal(read.prs.get("acme/web-app#12")?.feedback?.reviews[0]?.author, "alex");
  assert.equal(read.prs.has("acme/web-app#13"), false);
  assert.deepEqual(read.runs.get("acme/web-app/runs/7"), { status: "completed", conclusion: "failure", url: "run-url", failedJobs: [{ name: "deploy", conclusion: "failure" }], failedMore: 20 });
});
