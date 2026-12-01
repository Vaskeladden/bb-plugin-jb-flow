// What one CI watch (`wait_for_ci`) says after a hub read of its PR. Pure, so
// every rule is tested in ci-watch.test.ts; watchers.ts sends the notes.
import { z } from "zod";
import { verdictText, type FailedCheck, type PrLight, type Verdict } from "./hub-model.ts";

export const CI_TIMEOUT_MS = 3 * 3_600_000;
export const NO_CHECKS_AFTER_MS = 10 * 60_000;

/** Deploy-preview and housekeeping bots: their comments are not review feedback. */
const BOT_LOGINS = new Set(["vercel", "github-actions", "dependabot", "linear", "changeset-bot", "codecov", "netlify", "sonarcloud"]);
export const isBot = (login: string | null | undefined, body: string) =>
  login === undefined || login === null || login.endsWith("[bot]") || BOT_LOGINS.has(login) || /^\[vc\]:/.test(body);

export type CiWatch = {
  threadId: string;
  repo: string;
  pr: number;
  watchFor: "checks" | "reviews" | "both";
  since: number;
  /** Reviews/comments newer than this are reported; advances after each report. */
  reviewsSince?: number;
  headSha: string | null;
  /** "both" after its checks were reported: keep listening for reviews, end silently. */
  quiet?: boolean;
  /**
   * Wake at the first failed check run on the current head while the required checks still run
   * (`wait_for_ci` `early_failure`). Absent (watches stored before the option) means on.
   */
  earlyFailure?: boolean;
  /** Failed check runs already reported early on this head; a watch wakes early only on others. */
  reported?: ReportedFailures;
};

/**
 * The failed check runs a thread was told about early, on one head of one PR. Kept after its
 * watch ends (watchers.ts `ciReported`), so calling wait_for_ci again wakes only on a new failure;
 * dropped when the head moves or the PR closes.
 */
export type ReportedFailures = { headSha: string; checks: string[] };
/** A failed check run's identity: a re-run is a new job (another details URL), so failing again counts as new. */
export const failureId = (check: FailedCheck) => `${check.name}\n${check.url ?? ""}`;

export type CiStep = {
  notes: string[];
  /** The watch ends. */
  done: boolean;
  /** Something to tell the thread (or a silent end). */
  report: boolean;
  /** The failed check whose log should follow the notes. */
  logOf: FailedCheck | null;
  /** The watch after this read (since, head, mode, review cursor). */
  watch: CiWatch;
};

const short = (repo: string) => repo.split("/")[1];
const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** One read of a watched PR: what to say, and what the watch becomes. */
export function stepCiWatch(input: CiWatch, light: PrLight, verdict: Verdict, me: string | null, now: number): CiStep {
  const watch: CiWatch = { ...input };
  const notes: string[] = [];
  let done = false;
  let checksReported = false;
  let logOf: FailedCheck | null = null;

  if (light.state !== "OPEN") {
    notes.push(`PR ${short(watch.repo)}#${watch.pr} is now ${light.state.toLowerCase()}.`);
    done = true;
  }
  // A new push restarts the checks; keep waiting on the new head.
  if (watch.headSha !== null && watch.headSha !== light.headSha) watch.since = now;
  watch.headSha = light.headSha;
  // Failures reported on another head say nothing about this one.
  if (watch.reported && watch.reported.headSha !== light.headSha) delete watch.reported;
  const told = new Set(watch.reported?.checks ?? []);
  const newFailures = verdict.kind === "pending" ? verdict.failed.filter((check) => !told.has(failureId(check))) : [];

  if (!done && watch.watchFor !== "reviews") {
    let concluded = false;
    if (verdict.kind === "green" || verdict.kind === "draft" || verdict.kind === "failed") {
      notes.push(verdictText(light, verdict));
      if (verdict.kind === "failed") logOf = verdict.blocking.find((check) => check.url) ?? null;
      concluded = true;
    } else if (verdict.kind === "pending" && newFailures.length > 0 && watch.earlyFailure !== false) {
      // A job failed while the gate still runs: wake now with its log, not when the gate finishes.
      notes.push(earlyFailureText(watch, light, verdict, newFailures));
      logOf = newFailures.find((check) => check.url) ?? null;
      watch.reported = { headSha: light.headSha, checks: [...new Set([...told, ...verdict.failed.map(failureId)])] };
      concluded = true;
    } else if (verdict.kind === "none" && now - watch.since > NO_CHECKS_AFTER_MS) {
      notes.push(`${short(watch.repo)}#${watch.pr} has no CI checks after 10 minutes; nothing to wait for.`);
      concluded = true;
    }
    if (concluded) {
      // "both" keeps listening for reviews (review bots often answer after CI).
      if (watch.watchFor === "both") {
        watch.watchFor = "reviews";
        watch.quiet = true;
        checksReported = true;
      } else done = true;
    }
  }

  let reviewNews = false;
  if (watch.watchFor !== "checks" && light.feedback) {
    const cutoff = watch.reviewsSince ?? watch.since;
    const human = (author: string | null, body: string) => author !== me && !isBot(author, body);
    const reviews = light.feedback.reviews.filter((review) => review.at > cutoff && human(review.author, review.body));
    const comments = light.feedback.comments.filter((comment) => comment.at > cutoff && human(comment.author, comment.body));
    for (const review of reviews) notes.push(`Review from ${review.author ?? "someone"}: ${review.state}${review.body ? ` — ${truncate(review.body, 800)}` : ""}`);
    for (const comment of comments) notes.push(`Comment from ${comment.author ?? "someone"}: ${truncate(comment.body, 800)}`);
    if (reviews.length + comments.length > 0) {
      reviewNews = true;
      notes.push(`Full comments: \`gh pr view ${watch.pr} -R ${watch.repo} --comments\`; inline: \`gh api repos/${watch.repo}/pulls/${watch.pr}/comments\``);
      // Reviews only: done. Both: report now, keep watching the checks.
      if (watch.watchFor === "reviews") done = true;
    }
  }

  if (!done && now - watch.since > CI_TIMEOUT_MS) {
    // A quiet review watch already told the agent about its checks.
    const waiting = verdict.kind === "pending" ? ` (waiting for ${verdict.waitingFor})` : "";
    if (!watch.quiet) notes.push(`Still waiting on ${short(watch.repo)}#${watch.pr} after 3 hours${waiting}; stopped watching. ${light.url}`);
    done = true;
  }

  const report = done || reviewNews || checksReported;
  if (report && !done) watch.reviewsSince = now;
  return { notes, done, report, logOf, watch };
}

/**
 * «Early failure on web-app#12 at abc1234: Lint failed; Merge Gate not finished. Fix and push, or …»
 * Names only the failures not reported before on this head, each job once. The gate may not exist
 * yet, so «not finished».
 */
function earlyFailureText(watch: CiWatch, light: PrLight, verdict: Extract<Verdict, { kind: "pending" }>, failures: FailedCheck[]): string {
  const jobs = [...new Set(failures.map((check) => check.name))].join(", ");
  const plural = (n: number) => `${n} check${n === 1 ? "" : "s"}`;
  const unfinished = verdict.gates.length > 0 ? `; ${verdict.gates.join(", ")} not finished` : verdict.pending > 0 ? `; ${plural(verdict.pending)} not finished` : "";
  return `Early failure on ${short(watch.repo)}#${watch.pr} at ${light.headSha.slice(0, 7)}: ${jobs} failed${unfinished}. ${EARLY_FAILURE_ADVICE}`;
}
export const EARLY_FAILURE_ADVICE = "Fix and push, or call wait_for_ci again: it wakes only on new failures (early_failure: false waits for the verdict).";

/** `bb jb-flow wait-ci [--pr <n>] [--repo owner/name] [--for checks|reviews|both] [--no-early-failure] [--self|<thread-id>]` */
export function parseWaitCiArgs(args: string[]): { target: string; pr?: number; repo?: string; watchFor?: CiWatch["watchFor"]; earlyFailure: boolean } {
  const valueOf = (flag: string) => {
    const index = args.indexOf(flag);
    return index === -1 ? undefined : args[index + 1];
  };
  const taken = new Set(["--pr", "--for", "--repo"].flatMap((flag) => (args.includes(flag) ? [args.indexOf(flag), args.indexOf(flag) + 1] : [])));
  const positional = args.filter((arg, index) => !taken.has(index) && arg !== "--no-early-failure");
  const pr = valueOf("--pr");
  const repo = valueOf("--repo");
  const watchFor = valueOf("--for");
  return {
    target: positional[0] ?? "--self",
    ...(pr === undefined ? {} : { pr: Number(pr) }),
    ...(repo === undefined ? {} : { repo }),
    ...(watchFor === undefined && !args.includes("--for") ? {} : { watchFor: z.enum(["checks", "reviews", "both"]).parse(watchFor) }),
    earlyFailure: !args.includes("--no-early-failure"),
  };
}

/** The run and job behind a check's details link (`…/actions/runs/<run>/job/<job>`), for its failed log. */
export function logTargetOf(url: string | null): { runId: number; jobId: number | null } | null {
  const match = url ? /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(url) : null;
  return match ? { runId: Number(match[1]), jobId: match[2] ? Number(match[2]) : null } : null;
}
