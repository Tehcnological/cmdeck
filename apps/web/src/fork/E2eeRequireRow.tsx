import type { E2eeMode, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { SettingsRow } from "../components/settings/settingsLayout";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Switch } from "../components/ui/switch";
import { toastManager } from "../components/ui/toast";
import { useUpdateEnvironmentSettings } from "../hooks/useSettings";

/**
 * Settings > Connections, under End-to-end encryption: refuse remote sessions without it
 * (`e2eeMode: "require"`). Shown only while encryption is on.
 */
export function E2eeRequireRow({
  environmentId,
  e2eeMode,
  canManage,
}: {
  readonly environmentId: EnvironmentId;
  readonly e2eeMode: E2eeMode;
  readonly canManage: boolean;
}) {
  const gt = useGT();
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);
  const control = (
    <Switch
      aria-label={gt`Refuse remote sessions without end-to-end encryption`}
      checked={e2eeMode === "require"}
      disabled={!canManage}
      onCheckedChange={(required) => {
        updateEnvironmentSettings({ e2eeMode: required ? "require" : "prefer" });
        if (required) {
          toastManager.add({
            type: "warning",
            title: gt`Unencrypted remote sessions are refused`,
            description: gt`The official T3 Code apps and devices paired without encryption cannot connect until you turn this off. This machine itself still can.`,
          });
        }
      }}
    />
  );
  return (
    <SettingsRow
      title={gt`Require end-to-end encryption`}
      description={gt`Refuse every remote session that is not end-to-end encrypted, and remote file downloads and uploads over plain HTTP. Turn on only if every device you use is CMDeck: the official T3 Code apps cannot connect.`}
      control={
        canManage ? (
          control
        ) : (
          <SharedTooltipTrigger
            render={<span className="inline-flex">{control}</span>}
            label={gt`Your session does not have permission to manage access.`}
          />
        )
      }
    />
  );
}
