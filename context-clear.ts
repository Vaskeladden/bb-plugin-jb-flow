// A cleared thread starts over. Clearing its context (the thread monitor's
// Clear, `bb thread clear`, or bb's own) gives the agent a fresh memory while
// the chat above stays. bb marks the point with a `thread/context/cleared`
// event. Everything jb-flow reads from a thread's history to describe its
// state (the last reply, its report, what it asks you) starts there: a reply
// from before the clear belongs to a conversation the agent no longer has.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export type ContextClear = { seq: number; at: number };

type Events = Pick<BbPluginApi["sdk"]["threads"]["events"], "list">;
type Threads = { events: Events; output: BbPluginApi["sdk"]["threads"]["output"] };

const quietly = async <T>(read: () => Promise<T>, fallback: T): Promise<T> => {
  // A host without the event log keeps today's view: the whole history.
  try {
    return await read();
  } catch {
    return fallback;
  }
};

/** The thread's latest context clear; null when it was never cleared or its log can't be read. */
export async function latestClear(threads: Pick<Threads, "events">, threadId: string, signal?: AbortSignal): Promise<ContextClear | null> {
  const rows = await quietly(
    () => threads.events.list({ threadId, types: ["thread/context/cleared"], order: "desc", limit: "1", ...(signal ? { signal } : {}) }),
    [],
  );
  const row = rows[0];
  return row ? { seq: row.seq, at: row.createdAt } : null;
}

/** True when the thread was cleared and no turn has finished since: its last reply came before the clear. */
export async function replyBeforeClear(threads: Pick<Threads, "events">, threadId: string, signal?: AbortSignal): Promise<boolean> {
  const clear = await latestClear(threads, threadId, signal);
  if (clear === null) return false;
  const after = await quietly(
    () => threads.events.list({ threadId, afterSeq: String(clear.seq), types: ["turn/completed"], order: "asc", limit: "1", ...(signal ? { signal } : {}) }),
    [],
  );
  return after.length === 0;
}

/** `threads.output` since the latest clear: null when the thread's last reply came before it. */
export async function outputSinceClear(threads: Threads, threadId: string, signal?: AbortSignal): Promise<string | null> {
  const [output, before] = await Promise.all([
    quietly(() => threads.output({ threadId, ...(signal ? { signal } : {}) }), null),
    replyBeforeClear(threads, threadId, signal),
  ]);
  return before ? null : (output?.output ?? null);
}

/** A record written at `at` describes the conversation before the latest clear. */
export const beforeClear = (at: number, clear: ContextClear | null) => clear !== null && at <= clear.at;
