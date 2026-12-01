import { afterEach, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

function thread(id: string, status: PluginSidebarThread["status"]): PluginSidebarThread {
  return {
    id, parentThreadId: "thr_parent", projectId: "project", title: id, titleFallback: null, displayTitle: id,
    href: `/projects/project/threads/${id}`, sectionId: null, status, runtimeStatus: status,
    isHidden: false, isArchived: false, isUnread: false, isPinned: false,
    hasPendingInteraction: false, indicator: "idle", indicatorLabel: "Idle",
    createdAt: 10, updatedAt: 10, environment: null, host: null,
  } as PluginSidebarThread;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("draws a ```progress block as coloured bars and shimmers the line of a child that is working now", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const app = await loadPluginApp(() => import("./app"));
  const fence = app.codeFenceRenderers.find((slot) => slot.id === "progress")!;
  expect(fence.languages).toEqual(["progress"]);
  const code = [
    "[██████████] Export   done",
    "[██████░░░░] Import   60%  {thr_busy}",
    "[███░░░░░░░] Docs   30%  {thr_idle}",
    "[░░░░░░░░░░] Ship   waiting",
    "1 of 3 child threads done",
  ].join("\n");
  renderSlot(fence, { code, language: "progress", status: "closed", index: 0, message: {} as never, Original: () => null }, {
    sidebarThreads: { status: "ready", threads: [thread("thr_busy", "active"), thread("thr_idle", "idle")], projects: [], sections: [] },
  });
  const rows = Array.from(document.querySelectorAll<HTMLElement>(".jf-progress-row"));
  expect(rows.map((row) => row.dataset.tone)).toEqual(["done", "doing", "doing", "waiting"]);
  expect(rows.map((row) => row.hasAttribute("data-working"))).toEqual([false, true, false, false]);
  expect(document.querySelector(".jf-progress")?.textContent).not.toContain("thr_");
  expect(rows[1]!.querySelector(".jf-progress-status")?.textContent).toBe("working");
  expect(document.querySelector(".jf-progress-note")?.textContent).toBe("1 of 3 child threads done");
});

it("fills a «by itself» line in blue, outlines a «needs you» line with a raised hand, and lets the rainbow win", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const app = await loadPluginApp(() => import("./app"));
  const fence = app.codeFenceRenderers.find((slot) => slot.id === "progress")!;
  const code = [
    "[░░░░░░░░░░] CI and merge   by itself · 8 Dec",
    "[░░░░░░░░░░] ✋ Pick the name   needs you",
    "[░░░░░░░░░░] Release   by itself  {thr_busy}",
  ].join("\n");
  renderSlot(fence, { code, language: "progress", status: "closed", index: 0, message: {} as never, Original: () => null }, {
    sidebarThreads: { status: "ready", threads: [thread("thr_busy", "active")], projects: [], sections: [] },
  });
  const rows = Array.from(document.querySelectorAll<HTMLElement>(".jf-progress-row"));
  expect(rows.map((row) => row.dataset.tone)).toEqual(["auto", "you", "auto"]);
  const fill = (row: HTMLElement) => row.querySelector<HTMLElement>(".jf-progress-fill")!.style.width;
  expect(fill(rows[0]!)).toBe("100%");
  expect(rows[0]!.querySelector(".jf-progress-status")?.textContent).toBe("by itself · 8 Dec");
  expect(fill(rows[1]!)).toBe("0%");
  expect(rows[1]!.querySelector(".jf-progress-label")?.textContent).toBe("✋ Pick the name");
  expect(rows[1]!.querySelector(".jf-progress-status")?.textContent).toBe("needs you");
  expect(rows[2]!.hasAttribute("data-working")).toBe(true);
  expect(rows[2]!.querySelector(".jf-progress-status")?.textContent).toBe("working");
});
