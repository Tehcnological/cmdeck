import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DecisionModelSetting } from "@t3tools/contracts/fork";
import { useGT } from "gt-react";

import { ProviderModelPicker } from "../../components/chat/ProviderModelPicker";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
} from "../../components/settings/settingsLayout";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getTextGenerationModelOptionsByInstance } from "../../modelSelection";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useTextGenerationTargets } from "../../textGenerators";
import { useCanWriteAccessGatedSettings } from "../accessGatedSettings";

/** Settings > Memory: the text generator decision points and lessons ask (`cmdeck.decisionModel`). */
export function DecisionModelRow({
  environmentId,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const current = settings.cmdeck.decisionModel;
  const canWrite = useCanWriteAccessGatedSettings(environmentId);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  // The decision service only asks text generators, never a coding agent's provider.
  const targets = useTextGenerationTargets({
    environmentId,
    settings,
    providers: [],
    projectId: null,
    selections: [current],
  });
  const entries = targets.entries.filter((entry) => entry.enabled);
  const activeInstanceId = current?.instanceId ?? entries[0]?.instanceId;
  const save = (decisionModel: DecisionModelSetting | null) =>
    void updateSettings({
      environmentId,
      input: { patch: { cmdeck: { decisionModel } } },
    }).then(onChanged);

  return (
    <SettingsRow
      title={gt`Decision model`}
      description={gt`The text generator that reads chats for lessons and skill proposals. One off this machine and network only reads projects set to Any model. Set up text generators under Providers.`}
      resetAction={
        current !== null && canWrite ? (
          <SettingResetButton ariaLabel={gt`Clear the decision model`} onClick={() => save(null)} />
        ) : null
      }
      control={
        activeInstanceId === undefined ? (
          <span className="text-muted-foreground text-sm">{gt`No text generators yet`}</span>
        ) : (
          <ProviderModelPicker
            environmentId={environmentId}
            activeInstanceId={activeInstanceId}
            model={current?.model ?? ""}
            lockedProvider={null}
            instanceEntries={entries}
            modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
              settings,
              targets.providers,
              current?.instanceId,
              current?.model,
            )}
            disabled={!canWrite}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            {...(current === null
              ? { triggerLabel: gt({ context: "no decision model" })`None` }
              : {})}
            triggerAriaLabel={gt`Decision model`}
            onInstanceModelChange={(instanceId, model) => save({ instanceId, model })}
          />
        )
      }
    />
  );
}
