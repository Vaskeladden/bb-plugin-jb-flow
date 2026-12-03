import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { BbNavigate, PluginSidebarProject, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { EMPTY_WORKSPACES, inWorkspace, type WorkspaceState } from "./workspaces";

type Snapshot = { state: WorkspaceState; ready: boolean; error: string | null };
type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
let snapshot: Snapshot = { state: EMPTY_WORKSPACES, ready: false, error: null };
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let again = false;
// The rpc client of the newest mounted surface; module functions such as
// selectWorkspace write through it.
let client: Rpc | null = null;
function publish(next: Snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// The open workspace is one choice for the whole of bb, kept by the plugin's
// server: every window, pane and browser tab shows the same one, and a pick in
// one reaches the others through the change event. localStorage only paints
// the last known pick until the server answers; it is never the source.
const SELECTION_CACHE = "jb-flow-workspace";
const selectionListeners = new Set<() => void>();
let selection: string | null = null;
try {
  selection = localStorage.getItem(SELECTION_CACHE);
} catch {
  /* Storage can be unavailable in private windows. */
}
// A pick made here wins over server answers that were asked for before it was
// saved, so a slow refresh cannot put the old workspace back.
let selectionVersion = 0;
let selectionWrites = 0;
function notifySelection() {
  for (const listener of selectionListeners) listener();
}
function setSelection(id: string | null) {
  selection = id;
  try {
    if (id === null) localStorage.removeItem(SELECTION_CACHE);
    else localStorage.setItem(SELECTION_CACHE, id);
  } catch {
    /* Keep the in-memory selection. */
  }
}

function refreshWorkspaces(rpc: Rpc): Promise<void> {
  if (inflight) {
    again = true;
    return inflight;
  }
  const version = selectionVersion;
  const writing = selectionWrites > 0;
  inflight = rpc
    .call("workspaces_get", null)
    .then(
      ({ selected, ...state }) => {
        const changed =
          selected !== undefined &&
          unsaved === undefined &&
          version === selectionVersion &&
          !writing &&
          selectionWrites === 0 &&
          selected !== selection;
        if (changed) setSelection(selected);
        publish({ state, ready: true, error: null });
        if (changed) notifySelection();
      },
      (cause: unknown) =>
        publish({ ...snapshot, error: cause instanceof Error ? cause.message : String(cause) }),
    )
    .finally(() => {
      inflight = null;
      if (again) {
        again = false;
        void refreshWorkspaces(rpc);
      }
    });
  return inflight;
}

export function useWorkspaces() {
  const rpc = useRpc<typeof rpcContract>();
  client = rpc;
  const connection = useRealtimeConnectionState();
  const current = useSyncExternalStore(subscribe, () => snapshot);
  const refresh = useCallback((): Promise<void> => refreshWorkspaces(rpc), [rpc]);
  useEffect(() => {
    client = rpc;
    if (!snapshot.ready) void refresh();
  }, [rpc, refresh]);
  useRealtime("jb-flow-changed", () => {
    void refresh();
  });
  useEffect(() => {
    if (connection !== "connected") return;
    saveUnsaved(rpc);
    void refresh();
  }, [connection, refresh, rpc]);
  return { ...current, rpc, refresh };
}

/**
 * Opens a workspace in every window: null is All, "unassigned" is No
 * workspace. Shows here at once and saves on the server.
 */
let writes: Promise<void> = Promise.resolve();
// A pick the server has not taken yet (offline); saved again on reconnect so
// the old workspace does not come back. undefined: nothing waiting.
let unsaved: string | null | undefined;
function save(rpc: Rpc, id: string | null, version: number) {
  selectionWrites += 1;
  // Saves run one at a time in click order; a pick already overtaken by a
  // newer one is skipped, so the last click is what every window keeps.
  writes = writes
    .then(async () => {
      if (version !== selectionVersion) return;
      try {
        await rpc.call("workspace_select", { id });
        if (version === selectionVersion) unsaved = undefined;
      } catch (cause) {
        // A deleted workspace cannot be saved: take what the server has.
        const gone = cause instanceof Error && cause.message.includes("no longer exists");
        if (version === selectionVersion) unsaved = gone ? undefined : id;
      }
    })
    .finally(() => {
      selectionWrites -= 1;
      // Settle on what the server kept, even when the change event is lost.
      if (selectionWrites === 0) void refreshWorkspaces(rpc).catch(() => undefined);
    });
}
function saveUnsaved(rpc: Rpc) {
  if (unsaved !== undefined && selectionWrites === 0) save(rpc, unsaved, selectionVersion);
}
export function selectWorkspace(id: string | null) {
  selectionVersion += 1;
  setSelection(id);
  notifySelection();
  if (client) save(client, id, selectionVersion);
}
// The Workspaces setting (off by default). While off, everything behaves as
// "All": no filtering anywhere, whatever was selected before.
// The last known value paints the first frame, so a window does not show
// everything and then filter; the loaded setting replaces it.
const ENABLED_CACHE = "jb-flow-workspaces-on";
let workspacesEnabled = false;
try {
  workspacesEnabled = localStorage.getItem(ENABLED_CACHE) === "1";
} catch {
  /* Off until the setting loads. */
}
export function setWorkspacesEnabled(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(ENABLED_CACHE, "1");
    else localStorage.removeItem(ENABLED_CACHE);
  } catch {
    /* Only the first frame depends on it. */
  }
  if (workspacesEnabled === enabled) return;
  workspacesEnabled = enabled;
  notifySelection();
}
export function useSelectedWorkspace() {
  return useSyncExternalStore(
    (listener) => {
      selectionListeners.add(listener);
      return () => {
        selectionListeners.delete(listener);
      };
    },
    () => (workspacesEnabled ? selection : null),
  );
}
export function rememberWorkspaceThread(workspaceId: string | null, threadId: string) {
  try {
    localStorage.setItem(`jb-flow-workspace-last:${workspaceId ?? "all"}`, threadId);
  } catch {
    /* Navigation works without persistence. */
  }
}
export function lastWorkspaceThread(workspaceId: string | null): string | null {
  try {
    return localStorage.getItem(`jb-flow-workspace-last:${workspaceId ?? "all"}`);
  } catch {
    return null;
  }
}

/**
 * Selects a workspace and lands somewhere useful in it: the thread you last had
 * open there, otherwise a new thread in its first project. The top bar and the
 * palette both switch this way.
 */
export function switchWorkspace(
  id: string | null,
  {
    state,
    threads,
    projects,
    currentThreadId,
    navigate,
  }: {
    state: WorkspaceState;
    threads: readonly PluginSidebarThread[];
    projects: readonly Pick<PluginSidebarProject, "id">[];
    currentThreadId: string | null;
    navigate: Pick<BbNavigate, "toThread" | "toCompose">;
  },
) {
  // Another window may have switched the workspace while this one still shows
  // a thread from the old one; remember it only where it belongs.
  const outgoing = workspacesEnabled ? selection : null;
  const current = threads.find((thread) => thread.id === currentThreadId);
  if (current && inWorkspace(current, outgoing, state, threads))
    rememberWorkspaceThread(outgoing, current.id);
  selectWorkspace(id);
  const last = lastWorkspaceThread(id);
  const thread = threads.find(
    (thread) =>
      thread.id === last &&
      !thread.isArchived &&
      !thread.isHidden &&
      inWorkspace(thread, id, state, threads),
  );
  if (thread) {
    navigate.toThread(thread.id);
    return;
  }
  const workspace = state.workspaces.find((workspace) => workspace.id === id);
  const projectId = workspace?.projectIds.find((projectId) =>
    projects.some((project) => project.id === projectId),
  );
  navigate.toCompose({ ...(projectId ? { projectId } : {}), focusPrompt: true });
}
