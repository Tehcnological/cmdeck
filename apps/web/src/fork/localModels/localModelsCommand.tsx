import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { CpuIcon } from "lucide-react";

import type { CommandPaletteActionItem } from "../../components/CommandPalette.logic";
import { ITEM_ICON_CLASS } from "../../components/CommandPalette.logic";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useLocalModelsSwitch } from "./LocalModelsToggle";

export const commandOrder = 50;

const NO_ITEMS: ReadonlyArray<CommandPaletteActionItem> = [];

/** "Turn local models off/on" for the thread's environment, else the primary one. */
export function useCommandItems(): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const threadRef = useThreadRouteRef();
  const primary = useAtomValue(primaryEnvironmentIdAtom);
  const environmentId = threadRef?.environmentId ?? primary;
  const { off, canChange, toggle } = useLocalModelsSwitch(environmentId ?? ("" as EnvironmentId));
  if (environmentId === null || !canChange) return NO_ITEMS;
  return [
    {
      kind: "action",
      value: "action:cmdeck-local-models-toggle",
      searchTerms: ["local models", "gpu", "vram", "lm studio", "ollama", "unload", "free"],
      title: off ? gt`Turn local models on` : gt`Turn local models off`,
      description: off
        ? gt`CMDeck may use local models again`
        : gt`Frees the GPU: CMDeck stops using local models and unloads the ones it loaded`,
      icon: <CpuIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "localModels.toggle",
      run: toggle,
    },
  ];
}
