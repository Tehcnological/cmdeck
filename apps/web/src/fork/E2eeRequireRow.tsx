import { connectionSecurityBadge } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { E2eeMode } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { SettingsRow } from "../components/settings/settingsLayout";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Switch } from "../components/ui/switch";
import { toastManager } from "../components/ui/toast";
import { useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { useEnvironments } from "../state/environments";
import { usePreparedConnection } from "../state/session";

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
  const environment = useEnvironments().environments.find(
    (candidate) => candidate.environmentId === environmentId,
  );
  const prepared = usePreparedConnection(environmentId);
  const connectedTarget =
    environment?.connection.phase === "connected" && prepared._tag === "Some"
      ? prepared.value.target
      : null;
  const badge =
    environment === undefined
      ? null
      : connectionSecurityBadge({ entry: environment.entry, connectedTarget });
  // The host keeps only loopback and end-to-end encrypted sessions under "require", so turning it
  // on from any other session would cut that session off with no way back but this machine.
  // An SSH tunnel forwards to the host's loopback, so it survives too.
  const sessionSurvives =
    badge?.kind === "local" ||
    badge?.kind === "e2ee-app" ||
    connectedTarget?._tag === "SshConnectionTarget";
  const required = e2eeMode === "require";
  const description = gt`Refuse every remote session that is not end-to-end encrypted, and remote file downloads and uploads over plain HTTP. Turn on only if every device you use is CMDeck: the official T3 Code apps cannot connect.`;
  const disabledReason = !canManage
    ? gt`Your session does not have permission to manage access.`
    : !required && !sessionSurvives
      ? gt`This session is not end-to-end encrypted, so turning this on would disconnect it. Turn it on from this machine or from a CMDeck device paired with encryption.`
      : null;
  const control = (
    <Switch
      aria-label={gt`Refuse remote sessions without end-to-end encryption`}
      checked={required}
      disabled={disabledReason !== null}
      onCheckedChange={(next) => {
        updateEnvironmentSettings({ e2eeMode: next ? "require" : "prefer" });
        if (next) {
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
      description={
        canManage && !required && !sessionSurvives
          ? `${description} ${disabledReason}`
          : description
      }
      control={
        disabledReason === null ? (
          control
        ) : (
          <SharedTooltipTrigger
            render={<span className="inline-flex">{control}</span>}
            label={disabledReason}
          />
        )
      }
    />
  );
}
