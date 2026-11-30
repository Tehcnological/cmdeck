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

/**
 * Settings > Sharing & access (#91): warns when tailnet peers cannot reach this environment because
 * no Tailscale Serve route forwards to it, and adds one only when the person clicks.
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === null || !status.missing) return null;

  const runFix = async () => {
    setBusy(true);
    setError(null);
    const result = await fix({ environmentId, input: {} });
    setBusy(false);
    if (result._tag === "Failure") {
      const cause = Cause.squash(result.cause);
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    refresh();
  };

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
          title={canFix ? undefined : gt("Your session does not have permission to manage access.")}
          onClick={() => void runFix()}
        >
          {gt("Fix it", { $context: "button, adds a Tailscale Serve route" })}
        </Button>
      }
    >
      {error === null ? null : <p className="pt-2 text-xs text-destructive">{error}</p>}
    </SettingsRow>
  );
}
