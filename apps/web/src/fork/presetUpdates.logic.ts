import type { WorkflowPresetStatus } from "@t3tools/contracts";

/** Installed presets that differ from the bundled version and were not kept over it. */
export const offeredUpdates = (presets: ReadonlyArray<WorkflowPresetStatus>) =>
  presets.filter(
    (preset) => preset.state !== "missing" && preset.state !== "current" && !preset.kept,
  );

export interface PatchLine {
  readonly kind: "add" | "remove" | "hunk" | "context";
  readonly text: string;
}

/** A unified diff's body lines, without its file header. */
export const patchLines = (patch: string): ReadonlyArray<PatchLine> =>
  patch
    .replace(/\n$/, "")
    .split("\n")
    .filter((line) => !/^(?:={3,}|Index: |--- |\+\+\+ )/.test(line))
    .map((text) => ({
      kind: text.startsWith("@@")
        ? "hunk"
        : text.startsWith("+")
          ? "add"
          : text.startsWith("-")
            ? "remove"
            : "context",
      text,
    }));
