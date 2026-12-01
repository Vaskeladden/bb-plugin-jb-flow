import assert from "node:assert/strict";
import { test } from "node:test";
import { CI_TIMEOUT_MS, EARLY_FAILURE_ADVICE as ADVICE, failureId, logTargetOf, NO_CHECKS_AFTER_MS, parseWaitCiArgs, stepCiWatch, type CiWatch } from "./ci-watch.ts";
import { checksVerdict, type PrDetail, type PrLight, type Verdict } from "./hub-model.ts";

const NOW = Date.parse("2026-11-11T12:00:00Z");
const watch = (over: Partial<CiWatch> = {}): CiWatch => ({ threadId: "t1", repo: "acme/web-app", pr: 12, watchFor: "both", since: NOW - 60_000, headSha: "abc1234def", ...over });
const pr = (over: Partial<PrLight> = {}): PrLight => ({
  repo: "acme/web-app",
  number: 12,
  title: "Fix",
  url: "https://github.com/acme/web-app/pull/12",
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  reviewDecision: null,
  base: "main",
  head: "fix",
  headSha: "abc1234def",
  mergedAt: null,
  counts: { total: 10, pending: 0, failed: 0, passed: 10 },
  feedback: { reviews: [], comments: [] },
  readAt: NOW,
  ...over,
});
const green: Verdict = { kind: "green", required: [], passed: 10, total: 10, optionalFailed: [], more: 0, pending: 0, note: null };
const pending: Verdict = { kind: "pending", pending: 3, waitingFor: "required Merge Gate (queued or running)", failed: [], gates: ["Merge Gate"] };
const lint = { name: "Lint", conclusion: "failure", url: "https://github.com/acme/web-app/actions/runs/77/job/1" };
const failed: Verdict = { kind: "failed", blocking: [lint], optionalFailed: [], more: 0, pending: 40, note: null };

test("C7/C8: green on a 'both' watch reports and keeps a quiet reviews watch", () => {
  const step = stepCiWatch(watch(), pr(), green, "sam", NOW);
  assert.deepEqual(step.notes, ["✅ CI is green on web-app#12 (abc1234): 10 checks passed."]);
  assert.equal(step.done, false);
  assert.equal(step.report, true);
  assert.equal(step.watch.watchFor, "reviews");
  assert.equal(step.watch.quiet, true);
  assert.equal(step.watch.reviewsSince, NOW);
});

test("C7: a required check failing ends a checks watch at once, with its log", () => {
  const step = stepCiWatch(watch({ watchFor: "checks" }), pr({ counts: { total: 50, pending: 40, failed: 1, passed: 9 } }), failed, "sam", NOW);
  assert.equal(step.done, true);
  assert.match(step.notes[0]!, /^❌ CI failed on web-app#12 \(abc1234\): Lint\. 40 checks still running/);
  assert.equal(step.logOf, lint);
  assert.deepEqual(logTargetOf(step.logOf!.url), { runId: 77, jobId: 1 });
  assert.deepEqual(logTargetOf("https://github.com/acme/web-app/actions/runs/77"), { runId: 77, jobId: null });
  assert.equal(logTargetOf("https://ci.example.com/build/3"), null);
});

test("draft checks passed end a checks watch with the draft line, never the green one", () => {
  const draft: Verdict = { kind: "draft", required: ["Draft Gate"], standIns: [{ required: "Merge Gate", by: "Draft Gate" }], passed: 10, total: 10, optionalFailed: [], more: 0, pending: 0, note: null };
  const step = stepCiWatch(watch({ watchFor: "checks" }), pr({ isDraft: true }), draft, "sam", NOW);
  assert.equal(step.done, true);
  assert.match(step.notes[0]!, /^✅ Draft checks passed on web-app#12 \(abc1234\) \(draft PR, Draft Gate in place of Merge Gate\)/);
});

test("pending: nothing to say", () => {
  const step = stepCiWatch(watch(), pr({ counts: { total: 10, pending: 3, failed: 0, passed: 7 } }), pending, "sam", NOW);
  assert.equal(step.report, false);
  assert.deepEqual(step.notes, []);
});

test("C9: no checks after 10 minutes", () => {
  const none: Verdict = { kind: "none" };
  assert.equal(stepCiWatch(watch(), pr({ counts: null }), none, "sam", NOW).report, false);
  const late = stepCiWatch(watch({ watchFor: "checks", since: NOW - NO_CHECKS_AFTER_MS - 1 }), pr({ counts: null }), none, "sam", NOW);
  assert.deepEqual(late.notes, ["web-app#12 has no CI checks after 10 minutes; nothing to wait for."]);
  assert.equal(late.done, true);
});

test("C11: merged or closed ends the watch", () => {
  const step = stepCiWatch(watch(), pr({ state: "MERGED" }), green, "sam", NOW);
  assert.deepEqual(step.notes, ["PR web-app#12 is now merged."]);
  assert.equal(step.done, true);
});

test("C6: a new head restarts the clock", () => {
  const step = stepCiWatch(watch({ since: NOW - CI_TIMEOUT_MS + 1000 }), pr({ headSha: "fff0000aaa" }), pending, "sam", NOW);
  assert.equal(step.watch.since, NOW);
  assert.equal(step.watch.headSha, "fff0000aaa");
});

test("C10: human reviews and comments after the cutoff; not mine, not bots", () => {
  const feedback = {
    reviews: [
      { author: "alex", state: "CHANGES_REQUESTED", body: "Please rename", at: NOW - 1000 },
      { author: "alex", state: "COMMENTED", body: "old", at: NOW - 120_000 },
      { author: "sam", state: "COMMENTED", body: "mine", at: NOW - 1000 },
    ],
    comments: [
      { author: "vercel", body: "Preview ready", at: NOW - 1000 },
      { author: "ci-helper[bot]", body: "x", at: NOW - 1000 },
      { author: "kim", body: "[vc]: preview", at: NOW - 1000 },
      { author: "kim", body: "Looks good", at: NOW - 1000 },
    ],
  };
  const step = stepCiWatch(watch({ watchFor: "reviews" }), pr({ feedback }), pending, "sam", NOW);
  assert.deepEqual(step.notes.slice(0, 2), ["Review from alex: CHANGES_REQUESTED — Please rename", "Comment from kim: Looks good"]);
  assert.match(step.notes[2]!, /^Full comments:/);
  assert.equal(step.done, true);
  // "both": report reviews, keep watching checks.
  const both = stepCiWatch(watch(), pr({ feedback }), pending, "sam", NOW);
  assert.equal(both.done, false);
  assert.equal(both.report, true);
  assert.equal(both.watch.reviewsSince, NOW);
  // "checks": reviews are not its business.
  assert.equal(stepCiWatch(watch({ watchFor: "checks" }), pr({ feedback }), pending, "sam", NOW).report, false);
});

test("C12: three hours without news ends the watch; a quiet one ends silently", () => {
  const old = NOW - CI_TIMEOUT_MS - 1;
  const loud = stepCiWatch(watch({ since: old }), pr(), pending, "sam", NOW);
  assert.deepEqual(loud.notes, ["Still waiting on web-app#12 after 3 hours (waiting for required Merge Gate (queued or running)); stopped watching. https://github.com/acme/web-app/pull/12"]);
  const quiet = stepCiWatch(watch({ since: old, watchFor: "reviews", quiet: true }), pr(), pending, "sam", NOW);
  assert.deepEqual(quiet.notes, []);
  assert.equal(quiet.done, true);
  assert.equal(quiet.report, true);
});

// --- early failure: a check run fails while the required gate still runs ---------------

const running = { total: 50, pending: 40, failed: 1, passed: 9 };
const lintFailedEarly: Verdict = { kind: "pending", pending: 40, waitingFor: "required Merge Gate (queued or running)", failed: [lint], gates: ["Merge Gate"] };

test("early failure: wakes a checks watch at once with the head and the failed job's log", () => {
  const step = stepCiWatch(watch({ watchFor: "checks" }), pr({ counts: running }), lintFailedEarly, "sam", NOW);
  assert.deepEqual(step.notes, [`Early failure on web-app#12 at abc1234: Lint failed; Merge Gate not finished. ${ADVICE}`]);
  assert.equal(step.done, true);
  assert.equal(step.report, true);
  assert.equal(step.logOf, lint);
});

test("early failure on a 'both' watch reports once, then listens quietly for reviews", () => {
  const first = stepCiWatch(watch(), pr({ counts: running }), lintFailedEarly, "sam", NOW);
  assert.equal(first.report, true);
  assert.equal(first.done, false);
  assert.equal(first.watch.watchFor, "reviews");
  assert.equal(first.watch.quiet, true);
  const again = stepCiWatch(first.watch, pr({ counts: running }), lintFailedEarly, "sam", NOW + 60_000);
  assert.equal(again.report, false);
  assert.deepEqual(again.notes, []);
  const review = { reviews: [{ author: "alex", state: "COMMENTED", body: "Nit", at: NOW + 90_000 }], comments: [] };
  const later = stepCiWatch(first.watch, pr({ counts: running, feedback: review }), lintFailedEarly, "sam", NOW + 120_000);
  assert.equal(later.notes[0], "Review from alex: COMMENTED — Nit");
  assert.equal(later.done, true);
});

test("early failure without a known gate names the unfinished checks, or none, and a job in two suites once", () => {
  const unknown: Verdict = { ...lintFailedEarly, gates: [] } as Verdict;
  const step = stepCiWatch(watch({ watchFor: "checks" }), pr({ counts: running }), unknown, "sam", NOW);
  assert.deepEqual(step.notes, [`Early failure on web-app#12 at abc1234: Lint failed; 40 checks not finished. ${ADVICE}`]);
  // Required checks unreadable and nothing left running: no «0 checks» clause.
  const twice: Verdict = { kind: "pending", pending: 0, waitingFor: "the base branch's required checks (could not read them)", failed: [lint, { ...lint, url: "https://github.com/acme/web-app/actions/runs/78/job/2" }], gates: [] };
  const none = stepCiWatch(watch({ watchFor: "checks" }), pr({ counts: { total: 10, pending: 0, failed: 2, passed: 8 } }), twice, "sam", NOW);
  assert.deepEqual(none.notes, [`Early failure on web-app#12 at abc1234: Lint failed. ${ADVICE}`]);
});

test("called again after an early failure: no wake on the old failure, a wake on a later one (only it named), and a re-run that fails again counts", () => {
  const first = stepCiWatch(watch({ watchFor: "checks", headSha: null }), pr({ counts: running }), lintFailedEarly, "sam", NOW);
  assert.equal(first.done, true);
  assert.deepEqual(first.watch.reported, { headSha: "abc1234def", checks: [failureId(lint)] });
  // wait_for_ci again: a fresh watch that carries what was reported on this head (watchers.ts).
  const rearmed = watch({ watchFor: "checks", headSha: null, since: NOW + 60_000, reported: first.watch.reported! });
  const quiet = stepCiWatch(rearmed, pr({ counts: running }), lintFailedEarly, "sam", NOW + 60_000);
  assert.equal(quiet.report, false);
  // A job the gate waits for fails later: wake, naming only the new one, with its log.
  const build = { name: "Build", conclusion: "failure", url: "https://github.com/acme/web-app/actions/runs/77/job/3" };
  const later: Verdict = { ...lintFailedEarly, failed: [lint, build] } as Verdict;
  const woke = stepCiWatch(quiet.watch, pr({ counts: { ...running, failed: 2 } }), later, "sam", NOW + 120_000);
  assert.deepEqual(woke.notes, [`Early failure on web-app#12 at abc1234: Build failed; Merge Gate not finished. ${ADVICE}`]);
  assert.equal(woke.logOf, build);
  assert.deepEqual(woke.watch.reported?.checks, [failureId(lint), failureId(build)]);
  // Lint re-run and failed again: another job, so it is new.
  const rerun = { ...lint, url: "https://github.com/acme/web-app/actions/runs/77/job/4" };
  const again = stepCiWatch({ ...rearmed, reported: woke.watch.reported! }, pr({ counts: running }), { ...lintFailedEarly, failed: [rerun, build] } as Verdict, "sam", NOW + 180_000);
  assert.match(again.notes[0]!, /: Lint failed;/);
  // A required check failing after the re-arm still gives the failed verdict.
  const required = stepCiWatch(quiet.watch, pr({ counts: running }), failed, "sam", NOW + 120_000);
  assert.match(required.notes[0]!, /^❌ CI failed on web-app#12/);
  // early_failure false waits for the verdict.
  const waiting = stepCiWatch(watch({ watchFor: "checks", headSha: null, since: NOW + 300_000, earlyFailure: false }), pr({ counts: running }), later, "sam", NOW + 300_000);
  assert.equal(waiting.report, false);
});

test("failures reported on an old head are dropped once the head moves", () => {
  const rearmed = watch({ watchFor: "checks", headSha: null, reported: { headSha: "abc1234def", checks: [failureId(lint)] } });
  const pushed = stepCiWatch(rearmed, pr({ counts: running, headSha: "fff0000aaa" }), lintFailedEarly, "sam", NOW);
  assert.deepEqual(pushed.notes, [`Early failure on web-app#12 at fff0000: Lint failed; Merge Gate not finished. ${ADVICE}`]);
  assert.deepEqual(pushed.watch.reported, { headSha: "fff0000aaa", checks: [failureId(lint)] });
  const pending0 = stepCiWatch(rearmed, pr({ headSha: "fff0000aaa" }), pending, "sam", NOW);
  assert.equal(pending0.watch.reported, undefined);
});

test("wait-ci CLI: flags and the thread, --no-early-failure anywhere", () => {
  assert.deepEqual(parseWaitCiArgs([]), { target: "--self", earlyFailure: true });
  assert.deepEqual(parseWaitCiArgs(["--pr", "12", "--no-early-failure", "--for", "checks", "thr_1"]), { target: "thr_1", pr: 12, watchFor: "checks", earlyFailure: false });
  assert.deepEqual(parseWaitCiArgs(["--no-early-failure", "--self", "--repo", "acme/web-app"]), { target: "--self", repo: "acme/web-app", earlyFailure: false });
  assert.throws(() => parseWaitCiArgs(["--for", "everything"]));
});

test("early_failure false waits for the required checks' verdict, as before", () => {
  const off = stepCiWatch(watch({ watchFor: "checks", earlyFailure: false }), pr({ counts: running }), lintFailedEarly, "sam", NOW);
  assert.equal(off.report, false);
  assert.deepEqual(off.notes, []);
  // A watch stored before the option existed has no field: on.
  const stored = watch({ watchFor: "checks" });
  delete stored.earlyFailure;
  assert.equal(stepCiWatch(stored, pr({ counts: running }), lintFailedEarly, "sam", NOW).done, true);
});

test("a required check failing still reports the failed verdict, early failure on or off", () => {
  for (const earlyFailure of [true, false]) {
    const step = stepCiWatch(watch({ watchFor: "checks", earlyFailure }), pr({ counts: running }), failed, "sam", NOW);
    assert.match(step.notes[0]!, /^❌ CI failed on web-app#12 \(abc1234\): Lint\./);
    assert.equal(step.done, true);
  }
});

test("early failure: a cancelled run does not wake, and a new push starts over on the new head", () => {
  const gate = { name: "Merge Gate", state: "pending" as const, startedAt: NOW - 1000, url: null };
  const read = (headSha: string, conclusion: string): PrDetail => ({
    headSha,
    counts: running,
    suites: [{ failed: [{ ...lint, conclusion }], failedMore: 0, required: [{ name: "Build", state: "passed", startedAt: NOW - 2000, url: null }, gate] }],
    statuses: [],
    incomplete: false,
    lightCounts: running,
    readAt: NOW,
  });
  const rules = { names: ["Build", "Merge Gate"], classicUnreadable: false };
  const verdictOf = (light: PrLight, detail: PrDetail) => checksVerdict(light, detail, rules);
  // Cancelled: keeps waiting.
  const cancelled = stepCiWatch(watch({ watchFor: "checks" }), pr({ counts: running }), verdictOf(pr({ counts: running }), read("abc1234def", "cancelled")), "sam", NOW);
  assert.equal(cancelled.report, false);
  // A push: the old head's failure says nothing about the new one.
  const pushed = pr({ counts: running, headSha: "fff0000aaa" });
  const stale = stepCiWatch(cancelled.watch, pushed, verdictOf(pushed, read("abc1234def", "failure")), "sam", NOW + 60_000);
  assert.equal(stale.report, false);
  assert.equal(stale.watch.headSha, "fff0000aaa");
  assert.equal(stale.watch.since, NOW + 60_000);
  // The new head's own failure wakes, with its sha.
  const fresh = stepCiWatch(stale.watch, pushed, verdictOf(pushed, read("fff0000aaa", "failure")), "sam", NOW + 120_000);
  assert.deepEqual(fresh.notes, [`Early failure on web-app#12 at fff0000: Lint failed; Merge Gate not finished. ${ADVICE}`]);
  assert.equal(fresh.logOf?.url, lint.url);
});
