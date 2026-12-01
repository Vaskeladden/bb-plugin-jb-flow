import { useMemo } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  type ExperimentalCodeFenceRendererProps,
} from "@get-bb/plugin-sdk/app";
import { parseProgressFence } from "./progress-fence";
import { isBusy } from "./thread-states";
import "./progress-fence.css";

/**
 * A status report's ```progress block: a real bar, label and status per
 * milestone, coloured by state. A line whose child thread is working right
 * now shimmers in rainbow colours. It reads the thread's live state, so the
 * colour stops when the child stops.
 */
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
            <span className="jf-progress-bar" role="img" aria-label={`${Math.round(row.percent)}%`}>
              <span className="jf-progress-fill" style={{ width: `${Math.max(0, Math.min(100, row.percent))}%` }} />
            </span>
            <span className="jf-progress-label">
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
