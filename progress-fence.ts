// The ```progress block of a status report: one milestone per line, such as
// "[██████░░░░] Milestone B   60%  ← here". A line about a child thread ends
// with that child's id in braces ("{thr_abc123}"). The chat draws the block
// itself (progress-fence-view.tsx): real bars, one colour per state instead of
// a code highlighter's guesses, and a moving rainbow on the line of a child
// that is working right now. A step that will happen without the reader
// ("by itself": CI, an automatic merge, a timer) breathes in calm blue, and a
// step that waits for the reader ("needs you") is an amber outline with a
// raised hand, so the parent's status says whether to act or wait. The thread monitor reads its milestones through the same parser.

/** The fence language a status report's Progress block uses. */
export const PROGRESS_FENCE_LANGUAGE = "progress";

const THREAD_TAG = /\s*\{(thr_[A-Za-z0-9_-]+)\}/g;
const BAR_LINE = /^\s*\[([█▓▒░]+)\]\s+(.+?)\s*$/;

/**
 * What a milestone's colour says: finished, moving, happening without the
 * reader (auto), waiting for the reader's answer (you), stuck, or not begun.
 */
export type ProgressTone = "done" | "doing" | "auto" | "you" | "waiting" | "todo";

const NEEDS_YOU = /\bneeds? (?:you|me)\b|\byour (?:turn|answer|call)\b/i;
const BY_ITSELF = /\b(?:by itself|on its own|auto(?:matic(?:ally)?)?|by themselves|on their own)\b/i;
/** The raised hand a "needs you" line starts with; the view draws its own. */
const RAISED_HAND = /^\s*✋\uFE0F?\s*/u;

export type ProgressRow =
  | {
      kind: "bar";
      label: string;
      /** The words after the label: "done", "60%", "waiting", … */
      status: string;
      percent: number;
      tone: ProgressTone;
      /** The agent marked this milestone "← here". */
      here: boolean;
      /** The child threads the line is about, from its "{thr_…}" tags. */
      threadIds: string[];
    }
  | { kind: "text"; text: string; threadIds: string[] };

/** Remove every "{thr_…}" tag from a line. */
export function stripThreadTags(line: string): string {
  return line.replace(THREAD_TAG, "").replace(/\s+$/, "");
}

function toneOf(percent: number, status: string): ProgressTone {
  if (percent >= 100 || /\bdone\b/i.test(status)) return "done";
  if (NEEDS_YOU.test(status)) return "you";
  if (BY_ITSELF.test(status)) return "auto";
  if (/\b(?:wait\w*|block\w*|stuck|paused|asleep)\b/i.test(status)) return "waiting";
  return percent > 0 ? "doing" : "todo";
}

/** Read one line of a Progress block. */
export function parseProgressLine(raw: string): ProgressRow {
  const threadIds = Array.from(raw.matchAll(THREAD_TAG), (tag) => tag[1]!);
  const line = stripThreadTags(raw);
  const match = BAR_LINE.exec(line);
  if (!match) return { kind: "text", text: line.trim(), threadIds };
  const bar = Array.from(match[1]!);
  let rest = match[2]!;
  const here = rest.includes("←");
  rest = rest.replace(/\s*←.*$/, "");
  const percentText = /\b(\d{1,3}(?:\.\d+)?)%/.exec(rest);
  const percent = percentText
    ? Number(percentText[1])
    : /\bdone\b/i.test(rest)
      ? 100
      : (bar.filter((char) => char === "█").length / bar.length) * 100;
  // Columns are two or more spaces apart; without them, a trailing "60%" or "done" is the status.
  const columns = rest.split(/\s{2,}/);
  let label = columns[0]!;
  let status = columns.slice(1).join(" ");
  if (columns.length === 1) {
    const tail = /\s+(\d+(?:\.\d+)?%.*|done|by itself.*|needs? (?:you|me).*)$/i.exec(rest);
    if (tail) {
      label = rest.slice(0, tail.index);
      status = tail[1]!;
    }
  }
  const tone = toneOf(percent, status);
  if (tone === "you") label = label.replace(RAISED_HAND, "");
  return { kind: "bar", label: label.trim(), status: status.trim(), percent, tone, here, threadIds };
}

/** Split a Progress block into its rows. */
export function parseProgressFence(code: string): ProgressRow[] {
  return code
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(parseProgressLine);
}
