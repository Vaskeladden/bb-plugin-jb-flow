// The open workspace is one choice for the whole of bb: every window, pane and
// browser tab shows the same one, and it survives reloads, restarts, navigation
// and refreshes. It only falls back to All when someone picks All or the
// workspace is deleted.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { exampleWorkspaces } from "./workspaces.fixtures";
import type { Workspace } from "./workspaces";

const projects = [
  { id: "h", name: "acme-app", isPersonal: false, href: "/projects/h", settingsHref: "/projects/h/settings" },
  { id: "f", name: "globex-web", isPersonal: false, href: "/projects/f", settingsHref: "/projects/f/settings" },
];
const workspaces = exampleWorkspaces(projects);
const thread = (id: string, projectId: string) =>
  ({
    id,
    projectId,
    sectionId: null,
    parentThreadId: null,
    isArchived: false,
    isHidden: false,
    hasPendingInteraction: false,
    status: "idle",
    isUnread: false,
  }) as PluginSidebarThread;
const threads = [thread("ht", "h"), thread("ht2", "h"), thread("ft", "f")];

/** One bb server: the plugin's storage every window talks to. */
function fakeServer(options: { selected?: string | null; workspaces?: Workspace[] } = {}) {
  const server = {
    selected: options.selected ?? null,
    workspaces: options.workspaces ?? workspaces,
    windows: [] as { emitRealtime(channel: string, payload: unknown): Promise<void> }[],
    rpc: {
      workspaces_get: () => ({
        workspaces: server.workspaces,
        threadWorkspaces: {},
        selected: server.selected,
      }),
      workspace_select: ({ id }: { id: string | null }): { ok: boolean } | Promise<{ ok: boolean }> => {
        server.selected = id;
        return { ok: true };
      },
    },
    /** The change event the real server publishes to every connected window. */
    async push() {
      for (const window of server.windows) await window.emitRealtime("jb-flow-changed", {});
    },
  };
  return server;
}

/**
 * A fresh bb window: new JavaScript state and an empty sessionStorage, the
 * way a second window, a browser tab or bb after a restart starts.
 */
async function openWindow(
  server: ReturnType<typeof fakeServer>,
  context: { threadId?: string | null; projectId?: string | null } = {},
) {
  sessionStorage.clear();
  vi.resetModules();
  const app = await loadPluginApp(() => import("./app"));
  const options = {
    context,
    settings: { workspaces: true },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rpc: server.rpc as any,
    sidebarThreads: { status: "ready" as const, projects, threads, sections: [] },
  };
  const bar = renderSlot(
    app.appOverlays.find((overlay) => overlay.id === "workspace-topbar")!,
    {},
    options,
  );
  const route = renderSlot(
    app.appOverlays.find((overlay) => overlay.id === "workspace-route")!,
    {},
    options,
  );
  server.windows.push(bar);
  return { app, bar, route, options };
}

// Two windows render into one test document; each one queries its own part.
const selectedTab = (bar: { container: HTMLElement }) =>
  within(bar.container)
    .queryAllByRole("tab")
    .find((tab) => tab.getAttribute("aria-selected") === "true")
    ?.getAttribute("aria-label");

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("stores the pick on the server, so a reload or a restart opens the same workspace", async () => {
  const server = fakeServer();
  const first = await openWindow(server);
  fireEvent.click(await first.bar.findByRole("tab", { name: "Acme" }));
  await waitFor(() => expect(server.selected).toBe("acme"));
  first.bar.lifecycle.unmount();
  first.route.lifecycle.unmount();
  server.windows.length = 0;

  const reloaded = await openWindow(server);
  await waitFor(() => expect(selectedTab(reloaded.bar)).toBe("Acme"));
});

it("a second window opens on the same workspace and follows a change made in the first", async () => {
  const server = fakeServer();
  const one = await openWindow(server);
  fireEvent.click(await one.bar.findByRole("tab", { name: "Acme" }));
  await waitFor(() => expect(server.selected).toBe("acme"));

  const two = await openWindow(server);
  await waitFor(() => expect(selectedTab(two.bar)).toBe("Acme"));

  fireEvent.click(within(two.bar.container).getByRole("tab", { name: "Globex" }));
  await waitFor(() => expect(server.selected).toBe("globex"));
  await server.push();
  await waitFor(() => expect(selectedTab(one.bar)).toBe("Globex"));
  expect(selectedTab(two.bar)).toBe("Globex");
});

it("never shows All on the way in: the stored workspace is the first one painted", async () => {
  const server = fakeServer({ selected: "acme" });
  const win = await openWindow(server);
  const painted: (string | null | undefined)[] = [];
  await waitFor(() => {
    painted.push(win.bar.queryAllByRole("tab").length ? selectedTab(win.bar) : undefined);
    expect(selectedTab(win.bar)).toBe("Acme");
  });
  expect(painted.filter((tab) => tab !== undefined && tab !== "Acme")).toEqual([]);
});

it("a window that loads on another thread, a project or a thread from another workspace keeps it", async () => {
  const server = fakeServer({ selected: "acme" });
  const win = await openWindow(server, { threadId: "ht", projectId: "h" });
  await waitFor(() => expect(selectedTab(win.bar)).toBe("Acme"));
  await waitFor(() => expect(localStorage.getItem("jb-flow-workspace-last:acme")).toBe("ht"));
  for (const context of [
    { threadId: "ht2", projectId: "h" },
    { threadId: null, projectId: "h" },
    { threadId: "ft", projectId: "f" },
  ]) {
    win.route.unmount();
    win.route = renderSlot(
      win.app.appOverlays.find((overlay) => overlay.id === "workspace-route")!,
      {},
      { ...win.options, context },
    );
    // The bridge saw the thread: it remembers it under its own workspace.
    if (context.threadId)
      await waitFor(() =>
        expect(
          localStorage.getItem(`jb-flow-workspace-last:${context.threadId === "ft" ? "globex" : "acme"}`),
        ).toBe(context.threadId),
      );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(selectedTab(win.bar)).toBe("Acme");
  }
  expect(server.selected).toBe("acme");
  expect(win.route.inspection.rpcCalls.map((call) => call.method)).not.toContain("workspace_select");
});

it("quick picks are saved in click order, so the last click wins everywhere", async () => {
  const server = fakeServer();
  const select = server.rpc.workspace_select;
  // The first save is slow; without ordering the server would end on it.
  server.rpc.workspace_select = async (input: { id: string | null }) => {
    if (input.id === "acme") await new Promise((resolve) => setTimeout(resolve, 60));
    return select(input);
  };
  const win = await openWindow(server);
  fireEvent.click(await within(win.bar.container).findByRole("tab", { name: "Acme" }));
  fireEvent.click(within(win.bar.container).getByRole("tab", { name: "Globex" }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
  expect(server.selected).toBe("globex");
  expect(selectedTab(win.bar)).toBe("Globex");
});

it("a pick made while the server is unreachable is saved when the connection returns", async () => {
  const server = fakeServer({ selected: "acme" });
  const select = server.rpc.workspace_select;
  let offline = true;
  server.rpc.workspace_select = (input: { id: string | null }) => {
    if (offline) throw new Error("Connection lost");
    return select(input);
  };
  const win = await openWindow(server);
  fireEvent.click(await within(win.bar.container).findByRole("tab", { name: "Globex" }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(selectedTab(win.bar)).toBe("Globex");
  offline = false;
  await win.bar.setRealtimeConnectionState("reconnecting");
  await win.bar.setRealtimeConnectionState("connected");
  await waitFor(() => expect(server.selected).toBe("globex"));
  expect(selectedTab(win.bar)).toBe("Globex");
});

it("a switch made in another window does not overwrite that workspace's last thread", async () => {
  const server = fakeServer({ selected: "acme" });
  const win = await openWindow(server, { threadId: "ht", projectId: "h" });
  await waitFor(() => expect(selectedTab(win.bar)).toBe("Acme"));
  localStorage.setItem("jb-flow-workspace-last:globex", "ft");
  // Another window opens Globex; this one still shows the Acme thread.
  server.selected = "globex";
  await server.push();
  await waitFor(() => expect(selectedTab(win.bar)).toBe("Globex"));
  fireEvent.click(within(win.bar.container).getByRole("tab", { name: "Acme" }));
  await waitFor(() => expect(server.selected).toBe("acme"));
  expect(localStorage.getItem("jb-flow-workspace-last:globex")).toBe("ft");
});

it("an empty workspace list during a load does not throw the pick away", async () => {
  const server = fakeServer({ selected: "acme" });
  const win = await openWindow(server);
  await waitFor(() => expect(selectedTab(win.bar)).toBe("Acme"));
  // A refresh that briefly answers with no workspaces (server restarting).
  server.workspaces = [];
  await win.bar.emitRealtime("jb-flow-changed", {});
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  server.workspaces = workspaces;
  await win.bar.emitRealtime("jb-flow-changed", {});
  await waitFor(() => expect(selectedTab(win.bar)).toBe("Acme"));
  expect(server.selected).toBe("acme");
});

it("a server refresh keeps the pick, and a pick from elsewhere arrives with the refresh", async () => {
  const server = fakeServer({ selected: "acme" });
  const win = await openWindow(server);
  await waitFor(() => expect(selectedTab(win.bar)).toBe("Acme"));
  await win.bar.emitRealtime("jb-flow-changed", {});
  await win.bar.setRealtimeConnectionState("reconnecting");
  await win.bar.setRealtimeConnectionState("connected");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(selectedTab(win.bar)).toBe("Acme");
  // Another window (or the CLI) picks Globex.
  server.selected = "globex";
  await win.bar.emitRealtime("jb-flow-changed", {});
  await waitFor(() => expect(selectedTab(win.bar)).toBe("Globex"));
});

it("picking All still works and sticks for every window", async () => {
  const server = fakeServer({ selected: "acme" });
  const win = await openWindow(server);
  fireEvent.click(await win.bar.findByRole("tab", { name: "All" }));
  await waitFor(() => expect(server.selected).toBeNull());
  expect(selectedTab(win.bar)).toBe("All");
  const other = await openWindow(server);
  await waitFor(() => expect(other.bar.getAllByRole("tab").length).toBeGreaterThan(0));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(selectedTab(other.bar)).toBe("All");
});

it("deleting the open workspace falls back to All", async () => {
  const server = fakeServer({ selected: "acme" });
  const win = await openWindow(server);
  await waitFor(() => expect(selectedTab(win.bar)).toBe("Acme"));
  // The server forgets the pick when the workspace is removed.
  server.workspaces = workspaces.filter((workspace) => workspace.id !== "acme");
  server.selected = null;
  await win.bar.emitRealtime("jb-flow-changed", {});
  await waitFor(() => expect(selectedTab(win.bar)).toBe("All"));
});
