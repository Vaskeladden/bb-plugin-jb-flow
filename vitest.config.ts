import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    environment: "jsdom",
    // A UI test renders the whole plugin app in jsdom; a file's first render alone
    // can take 5 seconds, so vitest's default limit failed healthy tests.
    testTimeout: 20_000,
    include: [
      "workspaces.test.ts",
      "workspaces.ui.test.tsx",
      "studio.ui.test.tsx",
      "shell-appearance.ui.test.tsx",
      "live-activity.ui.test.tsx",
      "thread-status.test.ts",
      "status-copies.test.ts",
      "server-clear.test.ts",
      "thread-state.server.test.ts",
      "presets.server.test.ts",
      "family-notes.server.test.ts",
      "snooze-family.server.test.ts",
      "thread-states.test.ts",
      "section-order.test.ts",
      "palette.ui.test.tsx",
      "catch-up.ui.test.tsx",
      "row-status.ui.test.tsx",
      "thread-tree.ui.test.tsx",
      "thread-drag.ui.test.tsx",
      "stop-agent.ui.test.tsx",
      "progress-fence.ui.test.tsx",
      "workspace-selection.ui.test.tsx",
    ],
  },
});
