import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RoutingTierModels } from "@t3tools/contracts/fork";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { pickModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";

import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../modelSelection";
import { providerInstanceEntriesFor } from "../providerInstances";
import { useEnvironmentProviders } from "../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../state/server";
import { useCanWriteAccessGatedSettings } from "./accessGatedSettings";

type Tier = keyof RoutingTierModels;

/** Settings > Scheduled tasks: the model each routing tier tries first (`cmdeck.routingTierModels`). */
export function RoutingTierModelsSection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <RoutingTierRows key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function RoutingTierRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const canWrite = useCanWriteAccessGatedSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const tiers = settings.cmdeck.routingTierModels;
  const save = (tier: Tier, selection: ModelSelection | null) =>
    updateSettings({ cmdeck: { routingTierModels: { [tier]: selection } } });

  const row = (tier: Tier, label: string, description: string) => {
    const current = tiers[tier] ?? null;
    const activeInstanceId = current?.instanceId ?? entries[0]?.instanceId;
    return (
      <SettingsRow
        {...searchableSetting(`routing-tier-${tier}`)}
        title={label}
        description={description}
        resetAction={
          current !== null && canWrite ? (
            <SettingResetButton
              ariaLabel={gt`Use the task's own model for ${{ tier: label }}`}
              onClick={() => save(tier, null)}
            />
          ) : null
        }
        control={
          activeInstanceId === undefined ? (
            <span className="text-sm text-muted-foreground">{gt`No providers available`}</span>
          ) : (
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={activeInstanceId}
              model={current?.model ?? ""}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={getCustomModelOptionsByInstance(
                settings,
                providers,
                current?.instanceId,
                current?.model,
              )}
              disabled={!canWrite}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              {...(current === null
                ? {
                    triggerLabel: gt({
                      context: "routing tier keeps the task's model",
                    })`Task's model`,
                  }
                : {})}
              triggerAriaLabel={label}
              // Patches merge, so a new model also sends empty options to drop the old model's.
              onInstanceModelChange={(instanceId, model) =>
                save(tier, { options: [], ...pickModelSelection(current, instanceId, model) })
              }
            />
          )
        }
      />
    );
  };

  return (
    <SettingsSection id="routing-tiers" title={gt`Model per difficulty`}>
      {row(
        "simple",
        gt`Simple tasks`,
        gt`A scheduled task's new thread rated simple tries this model first. CMDeck rates each prompt from its wording; a tier left on the task's model changes nothing.`,
      )}
      {row(
        "medium",
        gt`Medium tasks`,
        gt`Tried first for a new scheduled thread rated medium: ordinary work over a few files or steps.`,
      )}
      {row(
        "complex",
        gt`Complex tasks`,
        gt`Tried first for a new scheduled thread rated complex: design, diagnosis or work across a whole system.`,
      )}
    </SettingsSection>
  );
}

export const settingsSection = {
  page: "scheduledTasks",
  order: 10,
  Component: RoutingTierModelsSection,
} as const;
