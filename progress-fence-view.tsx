import { useMemo } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  type ExperimentalCodeFenceRendererProps,
} from "@get-bb/plugin-sdk/app";
import { parseProgressFence, type ProgressTone } from "./progress-fence";
import { isBusy } from "./thread-states";
import "./progress-fence.css";

/**
 * A status report's ```progress block: a real bar, label and status per
 * milestone, coloured by state. A step that happens by itself breathes in
 * calm blue, a step that needs the reader is an amber outline with a raised
 * hand. A line whose child thread is working right now shimmers in rainbow
 * colours, whatever its words say. It reads the thread's live state, so the
 * colour stops when the child stops.
 */
/** How much of the bar is filled: all of it for a step that runs by itself, none for one that waits for the reader. */
function fillWidth(tone: ProgressTone, percent: number, active: boolean): number {
  if (!active && tone === "auto") return 100;
  if (!active && tone === "you") return 0;
  return Math.max(0, Math.min(100, percent));
}

function barLabel(tone: ProgressTone, percent: number, active: boolean): string {
  if (!active && tone === "auto") return "happens by itself";
  if (!active && tone === "you") return "needs you";
  return `${Math.round(percent)}%`;
}

export function ProgressFence({ code }: ExperimentalCodeFenceRendererProps) {
  const { threads } = useSidebarThreads();
  const rows = useMemo(() => parseProgressFence(code), [code]);
  const working = useMemo(
    () => new Set(threads.filter(isBusy).map((thread) => thread.id)),
    [threads],
  );
  return (
    <div className="jf-progress" data-testid="jf-progress">
      {rows.map((row, index) => {
        const active = row.threadIds.some((id) => working.has(id));
        if (row.kind === "text") {
          return (
            <div key={index} className="jf-progress-note" data-working={active || undefined}>
              {row.text}
            </div>
          );
        }
        return (
          <div
            key={index}
            className="jf-progress-row"
            data-tone={row.tone}
            data-here={row.here || undefined}
            data-working={active || undefined}
            title={active ? "A child thread is working on this now" : undefined}
          >
            <span className="jf-progress-bar" role="img" aria-label={barLabel(row.tone, row.percent, active)}>
              <span className="jf-progress-fill" style={{ width: `${fillWidth(row.tone, row.percent, active)}%` }} />
            </span>
            <span className="jf-progress-label">
              {row.tone === "you" && !active ? <span aria-hidden="true">✋ </span> : null}
              {row.label}
              {row.here ? <span className="jf-progress-here"> ← here</span> : null}
            </span>
            <span className="jf-progress-status">{active ? "working" : row.status}</span>
          </div>
        );
      })}
    </div>
  );
}
