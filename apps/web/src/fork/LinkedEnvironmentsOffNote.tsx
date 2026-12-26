import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";

import { Button } from "../components/ui/button";
import { useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { useEnvironment } from "../state/environments";
import { useEnvironmentScope } from "../state/session";

/**
 * Settings > Sharing & access: a machine refuses links while its Linked environments beta
 * is off, so say so beside Create link, before a code is sent, with the Labs toggle's shortcut.
 */
export function LinkedEnvironmentsOffNote({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const enabled = useEnvironment(environmentId)?.serverConfig?.settings.linkedEnvironmentsEnabled;
  const canTurnOn = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  if (enabled !== false) return null;
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>
        <T>Linked environments is off, so other machines cannot link to this one.</T>
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={!canTurnOn}
        title={
          canTurnOn ? undefined : gt`This connection lacks permission to change these settings.`
        }
        onClick={() => updateSettings({ linkedEnvironmentsEnabled: true })}
      >
        {gt({ context: "button, turns on the Linked environments beta" })`Turn on`}
      </Button>
    </span>
  );
}
