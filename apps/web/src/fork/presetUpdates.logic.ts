import type { WorkflowPresetStatus } from "@t3tools/contracts/fork";

/** Installed presets that differ from the bundled version, kept over it or not. */
export const reviewableUpdates = (presets: ReadonlyArray<WorkflowPresetStatus>) =>
  presets.filter((preset) => preset.state !== "missing" && preset.state !== "current");

/** What the banner offers: differing presets not kept, plus one the user reopened to review. */
export const offeredUpdates = (
  presets: ReadonlyArray<WorkflowPresetStatus>,
  reopened: string | null = null,
) => reviewableUpdates(presets).filter((preset) => !preset.kept || preset.id === reopened);

export interface PatchLine {
  readonly kind: "add" | "remove" | "hunk" | "context";
  readonly text: string;
}

/** A unified diff's body lines: everything from the first hunk on, so no change hides as a header. */
export const patchLines = (patch: string): ReadonlyArray<PatchLine> => {
  const lines = patch.replace(/\n$/, "").split("\n");
  const firstHunk = lines.findIndex((line) => line.startsWith("@@"));
  return (firstHunk === -1 ? [] : lines.slice(firstHunk)).map((text) => ({
    kind: text.startsWith("@@")
      ? "hunk"
      : text.startsWith("+")
        ? "add"
        : text.startsWith("-")
          ? "remove"
          : "context",
    text,
  }));
};
