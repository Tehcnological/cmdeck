import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT, plural, part, n } from "gt-react";
import { CpuIcon } from "lucide-react";
import { useEffect } from "react";

import { ComposerControl, ComposerControlIcon } from "../../components/chat/ComposerControl";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import { registerCommands } from "../../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { blocksLocalSend, isLocalModelsOff } from "./localModels.logic";
import { setLocalModels } from "./localModelsRpc";

/** The environment's local models switch, shared by the composer, palette and Settings. */
export function useLocalModelsSwitch(environmentId: EnvironmentId) {
  const gt = useGT();
  const off = useEnvironmentSettings(environmentId, isLocalModelsOff);
  const canChange = useAtomValue(setLocalModels.permissionAtom(environmentId));
  const set = useAtomCommand(setLocalModels);
  const setEnabled = async (enabled: boolean) => {
    const result = await set({ environmentId, input: { enabled } });
    if (result._tag !== "Success") return;
    const count = result.value.unloaded.length;
    toastManager.add(
      enabled
        ? {
            type: "success",
            title: gt`Local models on`,
            description: gt`Models load again on first use.`,
          }
        : {
            type: "success",
            title: gt`Local models off`,
            description:
              count === 0
                ? gt`CMDeck sends nothing to local models until you turn them back on.`
                : gt`Unloaded ${plural({ count }, { one: part`${n} model`, other: part`${n} models` })} to free the GPU.`,
          },
    );
  };
  return { off, canChange, setEnabled, toggle: () => setEnabled(off) };
}

/**
 * The composer's always-visible switch. In a thread on a local model while the switch is off, it
 * says so and turns local models back on in one click; the send stays disabled until then.
 */
export function LocalModelsToggle(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: Pick<ServerProvider, "inference"> | null | undefined;
}) {
  const gt = useGT();
  const { off, canChange, toggle } = useLocalModelsSwitch(props.environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "localModels.toggle");
  const blocked = blocksLocalSend(off, props.provider);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shortcut dispatcher lives outside React; the handler must see the current state.
  useEffect(() => {
    if (!canChange) return;
    return registerCommands({
      "localModels.toggle": (event) => {
        event.preventDefault();
        void toggle();
      },
    });
  }, [canChange, toggle]);

  const label = off
    ? gt`Local models are off. Turn them on.`
    : gt`Local models are on. Turn them off to free the GPU.`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ComposerControl
            size="xs"
            role="switch"
            aria-checked={!off}
            aria-label={label}
            disabled={!canChange}
            className={blocked ? "me-1 text-warning hover:text-warning" : "me-1"}
            onClick={() => void toggle()}
          />
        }
      >
        <span className="relative inline-flex">
          <ComposerControlIcon icon={CpuIcon} size="xs" />
          {off ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1/2 h-px w-4 -translate-x-1/2 -translate-y-1/2 -rotate-45 bg-current"
            />
          ) : null}
        </span>
        {blocked ? <span data-composer-control-label>{gt`Local models off`}</span> : null}
      </TooltipTrigger>
      <TooltipPopup side="top">{shortcut === null ? label : `${label} (${shortcut})`}</TooltipPopup>
    </Tooltip>
  );
}
