import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type * as Duration from "effect/Duration";

/** Requests CMDeck sends a model on its own, never a user's chat turn. */
export type BackgroundUse =
  | "threadTitle"
  | "branchName"
  | "commitMessage"
  | "prContent"
  | "reviewGuide"
  | "transcriptCleanup"
  | "decision"
  | "lessons"
  | "skillProposal";

export type BackgroundReasoning = "off" | "low";

export interface BackgroundProfile {
  readonly reasoning: BackgroundReasoning;
  readonly maxOutputTokens: number;
  /** Applies on local models; cloud requests keep their harness's own limits. */
  readonly timeout: Duration.Input;
}

/**
 * How each background request runs on a local model. Short answers skip reasoning; text a person
 * reads (commits, PRs) gets a little. Timeouts sit inside their callers' own waits: a launch waits
 * 20 s for a branch name, lessons and skill proposals 2 minutes. A decision point's own 5 to 10 s
 * deadline cuts in first and counts toward the slow-model notice itself.
 */
export const BACKGROUND_PROFILES: Readonly<Record<BackgroundUse, BackgroundProfile>> = {
  threadTitle: { reasoning: "off", maxOutputTokens: 256, timeout: "30 seconds" },
  branchName: { reasoning: "off", maxOutputTokens: 256, timeout: "18 seconds" },
  commitMessage: { reasoning: "low", maxOutputTokens: 1024, timeout: "60 seconds" },
  prContent: { reasoning: "low", maxOutputTokens: 2048, timeout: "90 seconds" },
  reviewGuide: { reasoning: "low", maxOutputTokens: 8192, timeout: "15 minutes" },
  transcriptCleanup: { reasoning: "off", maxOutputTokens: 4096, timeout: "60 seconds" },
  decision: { reasoning: "off", maxOutputTokens: 512, timeout: "10 seconds" },
  lessons: { reasoning: "low", maxOutputTokens: 2048, timeout: "100 seconds" },
  skillProposal: { reasoning: "low", maxOutputTokens: 4096, timeout: "100 seconds" },
};

const USE_BY_OPERATION: Readonly<Record<string, BackgroundUse>> = {
  generateThreadTitle: "threadTitle",
  generateBranchName: "branchName",
  generateCommitMessage: "commitMessage",
  generatePrContent: "prContent",
  generateReviewGuide: "reviewGuide",
  generateTranscriptionPostProcessing: "transcriptCleanup",
  decide: "decision",
  lessons: "lessons",
  skillProposals: "skillProposal",
};

export const backgroundUseOf = (operation: string): BackgroundUse | undefined =>
  USE_BY_OPERATION[operation];

// Each driver names its reasoning control; ACP agents mark theirs with the reasoning role.
const REASONING_OPTION_IDS = new Set(["thinking", "effort", "reasoningEffort"]);
// Pi offers "off", Codex "none" and "minimal", Claude stops at "low".
const LEVELS: Readonly<Record<BackgroundReasoning, ReadonlyArray<string>>> = {
  off: ["off", "none", "minimal", "low"],
  low: ["low", "minimal", "off", "none"],
};

/** The first of the profile's levels the model offers, or undefined. */
export const pickReasoningLevel = (
  reasoning: BackgroundReasoning,
  offered: ReadonlyArray<string>,
): string | undefined => LEVELS[reasoning].find((level) => offered.includes(level));

/** Whether the selection already carries a reasoning level the user chose. */
export function hasReasoningChoice(
  selection: ModelSelection,
  provider?: ServerProvider | undefined,
): boolean {
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  const roleIds = (model?.capabilities?.optionDescriptors ?? [])
    .filter((descriptor) => descriptor.role === "reasoning")
    .map((descriptor) => descriptor.id);
  return (
    selection.options?.some(
      (option) => REASONING_OPTION_IDS.has(option.id) || roleIds.includes(option.id),
    ) ?? false
  );
}

/**
 * A local model's selection with the reasoning its use needs, through the driver's own option.
 * A reasoning value already on the selection is the user's choice and stays.
 */
export function withBackgroundReasoning(
  selection: ModelSelection,
  provider: ServerProvider | undefined,
  operation: string,
): ModelSelection {
  const use = backgroundUseOf(operation);
  if (use === undefined || provider?.inference !== "local") return selection;
  const model = provider.models.find((candidate) => candidate.slug === selection.model);
  const descriptor = model?.capabilities?.optionDescriptors?.find(
    (candidate) =>
      candidate.type === "select" &&
      (candidate.role === "reasoning" || REASONING_OPTION_IDS.has(candidate.id)),
  );
  if (descriptor === undefined || descriptor.type !== "select") return selection;
  if (selection.options?.some((option) => option.id === descriptor.id)) return selection;
  const level = pickReasoningLevel(
    BACKGROUND_PROFILES[use].reasoning,
    descriptor.options.map((option) => option.id),
  );
  if (level === undefined) return selection;
  return {
    ...selection,
    options: [...(selection.options ?? []), { id: descriptor.id, value: level }],
  };
}
