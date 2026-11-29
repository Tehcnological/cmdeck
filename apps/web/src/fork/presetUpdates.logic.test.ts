import type { WorkflowPresetStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { offeredUpdates, patchLines } from "./presetUpdates.logic";

const preset = (state: WorkflowPresetStatus["state"], kept = false): WorkflowPresetStatus => ({
  id: state,
  name: `${state}.ts`,
  title: state,
  state,
  kept,
});

describe("preset updates", () => {
  it("offers files that differ from the bundled version unless kept", () => {
    const presets = [
      preset("missing"),
      preset("current"),
      preset("outdated"),
      preset("modified"),
      preset("unknown"),
      preset("modified", true),
    ];
    expect(offeredUpdates(presets).map((entry) => entry.id)).toEqual([
      "outdated",
      "modified",
      "unknown",
    ]);
  });

  it("reads a unified diff without its file header", () => {
    const patch =
      "===================================================================\n--- installed/a.ts\n+++ bundled/a.ts\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n";
    expect(patchLines(patch)).toEqual([
      { kind: "hunk", text: "@@ -1,2 +1,2 @@" },
      { kind: "context", text: " a" },
      { kind: "remove", text: "-b" },
      { kind: "add", text: "+c" },
    ]);
  });
});
