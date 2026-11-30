import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { Switch } from "../../components/ui/switch";
import { useLocalModelsSwitch } from "./LocalModelsToggle";

/** Settings > Inference: the same local models switch as the composer's. */
export function LocalModelsSection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <LocalModelsSwitchRow
      key={environment.environmentId}
      environmentId={environment.environmentId}
    />
  );
}

function LocalModelsSwitchRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { off, canChange, setEnabled } = useLocalModelsSwitch(environmentId);
  return (
    <SettingsSection id="local-models" title={gt("Local models")}>
      <SettingsRow
        {...searchableSetting("local-models")}
        title={gt("Use local models")}
        description={gt(
          "Turn this off to free the GPU for something else. CMDeck then sends titles, commit and pull request text, decisions and other background writing to a cloud model if you allow one, or skips it, and unloads the local models it loaded. Engines keep running, and models load again on first use once this is back on.",
        )}
        control={
          <Switch
            checked={!off}
            disabled={!canChange}
            aria-label={gt("Use local models")}
            onCheckedChange={(checked) => void setEnabled(checked)}
          />
        }
      />
    </SettingsSection>
  );
}

export const settingsSection = {
  page: "inference",
  order: 5,
  Component: LocalModelsSection,
} as const;
