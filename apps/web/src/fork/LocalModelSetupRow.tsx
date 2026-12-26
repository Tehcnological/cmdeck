import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { UseLocalModelDialog } from "../components/settings/UseLocalModelDialog";
import { serverEnvironment } from "../state/server";

/** Full setup's "Use a local model" row, for an environment that may search for model servers. */
export function LocalModelSetupRow({
  environmentId,
  machineLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
}) {
  const canDiscover = useAtomValue(
    serverEnvironment.discoverInferenceServers.permissionAtom(environmentId),
  );
  const [open, setOpen] = useState(false);
  return (
    <>
      {canDiscover ? (
        <div className="flex min-h-9 items-center gap-3">
          <span className="min-w-0 flex-1 text-sm text-muted-foreground">
            <T>Run models on your own hardware. Cloud agents remain available.</T>
          </span>
          <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
            <T>Use a local model</T>
          </Button>
        </div>
      ) : null}
      {open ? (
        <UseLocalModelDialog
          environmentId={environmentId}
          machineLabel={machineLabel}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
