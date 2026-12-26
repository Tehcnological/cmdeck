import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "@effect/vitest";

import { BACKGROUND_PROFILES, backgroundUseOf, withBackgroundReasoning } from "./profiles.ts";

const instanceId = ProviderInstanceId.make("pi_local");

const local = (levels: ReadonlyArray<string>, optionId = "thinking"): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-29T00:00:00.000Z",
  inference: "local",
  models: [
    {
      slug: "t3-lmstudio/bonsai-27b",
      name: "bonsai-27b",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: optionId,
            label: "Reasoning",
            type: "select",
            options: levels.map((id) => ({ id, label: id })),
          },
        ],
      },
    },
  ],
  slashCommands: [],
  skills: [],
});

const selection = { instanceId, model: "t3-lmstudio/bonsai-27b" };

describe("background profiles", () => {
  it("covers every request CMDeck sends a model on its own", () => {
    for (const operation of [
      "generateThreadTitle",
      "generateBranchName",
      "generateCommitMessage",
      "generatePrContent",
      "generateReviewGuide",
      "generateTranscriptionPostProcessing",
      "decide",
      "lessons",
      "skillProposals",
    ]) {
      const use = backgroundUseOf(operation);
      expect(use, operation).toBeDefined();
      expect(BACKGROUND_PROFILES[use!].maxOutputTokens).toBeGreaterThan(0);
    }
  });

  it("turns reasoning off for titles and keeps a little for commit messages", () => {
    const pi = local(["off", "minimal", "low", "medium", "high"]);
    expect(withBackgroundReasoning(selection, pi, "generateThreadTitle").options).toEqual([
      { id: "thinking", value: "off" },
    ]);
    expect(withBackgroundReasoning(selection, pi, "generateBranchName").options).toEqual([
      { id: "thinking", value: "off" },
    ]);
    expect(withBackgroundReasoning(selection, pi, "generateCommitMessage").options).toEqual([
      { id: "thinking", value: "low" },
    ]);
  });

  it("asks for the lowest level each driver names", () => {
    const codex = local(["none", "low", "medium", "high"], "reasoningEffort");
    expect(withBackgroundReasoning(selection, codex, "generateThreadTitle").options).toEqual([
      { id: "reasoningEffort", value: "none" },
    ]);
    const claude = local(["low", "medium", "high"], "effort");
    expect(withBackgroundReasoning(selection, claude, "generateThreadTitle").options).toEqual([
      { id: "effort", value: "low" },
    ]);
  });

  it("keeps a reasoning level the user chose, and leaves cloud models and chat turns alone", () => {
    const pi = local(["off", "low", "high"]);
    const chosen = { ...selection, options: [{ id: "thinking", value: "high" }] };
    expect(withBackgroundReasoning(chosen, pi, "generateThreadTitle")).toEqual(chosen);
    expect(
      withBackgroundReasoning(selection, { ...pi, inference: "cloud" }, "generateThreadTitle"),
    ).toEqual(selection);
    expect(withBackgroundReasoning(selection, pi, "sendTurn")).toEqual(selection);
  });
});
