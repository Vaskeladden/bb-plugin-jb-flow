import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { selectWorkspace } from "./workspace-client";

function thread(id: string, parentThreadId: string | null = null, sectionId = "bugs"): PluginSidebarThread {
  return {
    id, parentThreadId, projectId: "project", title: id, titleFallback: null, displayTitle: id,
    href: `/projects/project/threads/${id}`, sectionId, status: "idle", runtimeStatus: "idle",
    isHidden: false, isArchived: false, isUnread: false, isPinned: false,
    hasPendingInteraction: false, indicator: "idle", indicatorLabel: "Idle",
    createdAt: 10, updatedAt: Date.now(), environment: null, host: null,
  } as PluginSidebarThread;
}

afterEach(() => { cleanup(); localStorage.clear(); selectWorkspace(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** jsdom lays nothing out: every box is a 28px row in a 300px-wide sidebar. */
function layOut() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, right: 300, top: 0, bottom: 28, width: 300, height: 28, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
}

async function sidebar() {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const calls = { reparent: vi.fn((input: unknown) => ({ changed: true, input })), move: vi.fn((input: unknown) => ({ ok: true, input })) };
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(app.threadLists.find((item) => item.id === "triage")!, {
    activeThreadId: "other", activeProjectId: "project", onNavigate: vi.fn(), isCompactViewport: false, searchQuery: "",
  }, {
    rpc: {
      state_get: () => ({ projectShortNames: {}, stripProjectPrefixes: [], awaiting: {}, promised: {}, waitingOthers: {}, sectionOrder: [], laneSections: {}, sectionProjects: {}, threadPrs: {}, running: {}, watching: {}, snoozedSectionId: null, snoozes: {}, tags: {}, machines: { hosts: [], localHostId: null, environmentHosts: {}, threadHosts: {} } }),
      workspaces_get: () => ({ workspaces: [], threadWorkspaces: {} }),
      section_order_set: () => ({ ok: true }),
      thread_reparent: calls.reparent,
      thread_move: calls.move,
    },
    sidebarThreads: { status: "ready", threads: [thread("parent"), thread("child", "parent"), thread("other")],
      projects: [{ id: "project", name: "Example", isPersonal: false, href: "/projects/project", settingsHref: "/projects/project/settings" }],
      sections: [{ id: "bugs", name: "Bugs", createdAt: 1, updatedAt: 1 }, { id: "ideas", name: "Ideas", createdAt: 2, updatedAt: 2 }] },
  });
  // Open the family; it may still be open from an earlier test, or close again while the state loads.
  await waitFor(() => {
    if (!row("child")) {
      const toggle = slot.queryByRole("button", { name: "Expand child threads of parent" });
      if (toggle) fireEvent.click(toggle);
    }
    expect(row("child")).toBeTruthy();
  });
  layOut();
  return { slot, calls };
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-jb-flow-row="${id}"]`)!;
const section = (id: string) => document.querySelector<HTMLElement>(`[data-jb-drop-section="${id}"]`)!;

/** Press on `from`, move over `over` at height `y` inside its 28px box, and (unless `release` is false) let go. */
async function drag(from: string, over: HTMLElement, y = 14, release = true) {
  // jsdom has no elementFromPoint: answer with the element under the pointer.
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => over });
  fireEvent.pointerDown(row(from), { button: 0, clientX: 20, clientY: 0, pointerType: "mouse" });
  await act(async () => { window.dispatchEvent(new MouseEvent("pointermove", { clientX: 40, clientY: y })); });
  if (release) await act(async () => { window.dispatchEvent(new MouseEvent("pointerup", { clientX: 40, clientY: y })); });
}

it("drops a thread onto another row: the row lights up, then the thread becomes its child", async () => {
  const { slot, calls } = await sidebar();
  await drag("other", row("parent"), 14, false);
  expect(slot.getByText("→ make it a child of parent")).toBeTruthy();
  expect(row("parent").className).toContain("ring-primary");
  await act(async () => { window.dispatchEvent(new MouseEvent("pointerup", { clientX: 40, clientY: 14 })); });
  await waitFor(() => expect(calls.reparent).toHaveBeenCalledWith({ threadId: "other", parentThreadId: "parent", via: "drag" }));
  expect(calls.move).not.toHaveBeenCalled();
});

it("the edge of a row is between rows: it moves the thread to that section as before", async () => {
  const { calls } = await sidebar();
  await drag("other", row("parent"), 2);
  // Over the edge, no row is the target, and the element isn't in a section here: nothing happens.
  expect(calls.reparent).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  layOut();
  await drag("other", section("ideas"));
  await waitFor(() => expect(calls.move).toHaveBeenCalledWith({ threadId: "other", sectionId: "ideas", via: "drag" }));
  expect(calls.reparent).not.toHaveBeenCalled();
});

it("drags a child out to another section: it leaves its family and moves there", async () => {
  const { slot, calls } = await sidebar();
  await drag("child", section("ideas"), 14, false);
  expect(slot.getByText("→ drop to move and take it out of its family")).toBeTruthy();
  await act(async () => { window.dispatchEvent(new MouseEvent("pointerup", { clientX: 40, clientY: 14 })); });
  await waitFor(() => expect(calls.reparent).toHaveBeenCalledWith({ threadId: "child", parentThreadId: null, sectionId: "ideas", via: "drag" }));
  expect(calls.move).not.toHaveBeenCalled();
});

it("drags a child onto empty sidebar space: it leaves its family and keeps its section", async () => {
  const { calls } = await sidebar();
  await drag("child", document.querySelector("nav")!);
  await waitFor(() => expect(calls.reparent).toHaveBeenCalledWith({ threadId: "child", parentThreadId: null, via: "drag" }));
});

it("refuses to put a thread under its own child", async () => {
  const { slot, calls } = await sidebar();
  await drag("parent", row("child"), 14, false);
  expect(slot.getByText("can't go under itself")).toBeTruthy();
  expect(row("child").className).toContain("ring-destructive");
  await act(async () => { window.dispatchEvent(new MouseEvent("pointerup", { clientX: 40, clientY: 14 })); });
  expect(calls.reparent).not.toHaveBeenCalled();
  expect(calls.move).not.toHaveBeenCalled();
});

it("dropping a child back on its own parent changes nothing", async () => {
  const { slot, calls } = await sidebar();
  await drag("child", row("parent"), 14, false);
  expect(slot.getByText("already a child of parent")).toBeTruthy();
  await act(async () => { window.dispatchEvent(new MouseEvent("pointerup", { clientX: 40, clientY: 14 })); });
  expect(calls.reparent).not.toHaveBeenCalled();
});

it("the family's expand arrow counts as its row", async () => {
  const { calls } = await sidebar();
  await drag("other", document.querySelector<HTMLElement>('[data-jb-flow-branch="parent"] .jf-thread-disclosure')!);
  await waitFor(() => expect(calls.reparent).toHaveBeenCalledWith({ threadId: "other", parentThreadId: "parent", via: "drag" }));
});

it("a filter chip or other button is not empty space: a child dropped there stays", async () => {
  const { calls } = await sidebar();
  await drag("child", document.querySelector<HTMLElement>("nav .jf-filter-chip")!);
  expect(calls.reparent).not.toHaveBeenCalled();
  expect(calls.move).not.toHaveBeenCalled();
});
