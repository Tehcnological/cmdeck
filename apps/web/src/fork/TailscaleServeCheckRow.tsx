import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { SettingsRow } from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { useAtomCommand } from "../state/use-atom-command";

const tailscaleServeCheckStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:tailscale-serve-check-status",
  tag: CMDECK_WS_METHODS.tailscaleServeCheckStatus,
  staleTimeMs: 0,
});

const fixTailscaleServe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:tailscale-serve-check-fix",
  tag: CMDECK_WS_METHODS.tailscaleServeCheckFix,
});

const removeTailscaleServe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:tailscale-serve-check-remove",
  tag: CMDECK_WS_METHODS.tailscaleServeCheckRemove,
});

/**
 * Settings > Sharing & access (#91): warns when tailnet peers cannot reach this environment because
 * no Tailscale Serve route forwards to it, adds one only when the person clicks, and shows the route
 * it added with a way to remove it.
 */
export function TailscaleServeCheckRow({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const statusAtom = tailscaleServeCheckStatus({ environmentId, input: {} });
  const status = AsyncResult.getOrElse(useAtomValue(statusAtom), () => null);
  const refresh = useAtomRefresh(statusAtom);
  const canFix = useAtomValue(fixTailscaleServe.permissionAtom(environmentId));
  const fix = useAtomCommand(fixTailscaleServe, { reportFailure: false });
  const remove = useAtomCommand(removeTailscaleServe, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === null) return null;
  const addedServePort = status.missing ? undefined : status.addedServePort;
  if (!status.missing && addedServePort === undefined) return null;

  const run = async (command: typeof fix) => {
    setBusy(true);
    setError(null);
    const result = await command({ environmentId, input: {} });
    setBusy(false);
    if (result._tag === "Failure") {
      const cause = Cause.squash(result.cause);
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    refresh();
  };

  const errorLine =
    error === null ? null : <p className="pt-2 text-xs text-destructive">{error}</p>;
  const noPermission = canFix
    ? undefined
    : gt("Your session does not have permission to manage access.");

  if (addedServePort !== undefined) {
    return (
      <SettingsRow
        title={gt("Tailscale Serve route added by CMDeck")}
        description={gt(
          "Fix it published this CMDeck on Tailscale Serve port {servePort}, so other machines on your tailnet can reach it. Remove takes the route away. Turning off Linked environments removes it too.",
          { servePort: addedServePort },
        )}
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={!canFix || busy}
            title={noPermission}
            onClick={() => void run(remove)}
          >
            {gt("Remove", { $context: "button, removes the Tailscale Serve route CMDeck added" })}
          </Button>
        }
      >
        {errorLine}
      </SettingsRow>
    );
  }

  return (
    <SettingsRow
      title={gt("Tailscale Serve route missing")}
      description={gt(
        "Other machines on your tailnet, including linked environments, cannot reach this CMDeck. It listens only on this machine, on port {port}, and Tailscale Serve has no route to it. Fix it adds a route that stays after a restart.",
        { port: status.port },
      )}
      control={
        <Button
          size="xs"
          variant="outline"
          disabled={!canFix || busy}
          title={noPermission}
          onClick={() => void run(fix)}
        >
          {gt("Fix it", { $context: "button, adds a Tailscale Serve route" })}
        </Button>
      }
    >
      {errorLine}
    </SettingsRow>
  );
}
