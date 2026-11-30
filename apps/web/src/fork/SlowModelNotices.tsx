import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { TimerIcon } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";

const backgroundModelNotices = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:background-models-notices",
  tag: CMDECK_WS_METHODS.backgroundModelsNotices,
  staleTimeMs: 0,
});

const dismissBackgroundModelNotice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:background-models-dismiss",
  tag: CMDECK_WS_METHODS.backgroundModelsDismiss,
});

/** Settings > Providers: local models too slow for titles, branch names and commit messages. */
export function SlowModelNotices({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const query = useEnvironmentQuery(backgroundModelNotices({ environmentId, input: {} }));
  const canDismiss = useAtomValue(dismissBackgroundModelNotice.permissionAtom(environmentId));
  const dismiss = useAtomCommand(dismissBackgroundModelNotice);
  const notices = query.data?.notices ?? [];
  if (notices.length === 0) return null;
  return (
    <div className="space-y-2">
      {notices.map((notice) => (
        <Alert key={`${notice.instanceId}:${notice.model}`} variant="warning">
          <TimerIcon />
          <AlertTitle>
            {gt("{model} is too slow for background writing", { model: notice.model })}
          </AlertTitle>
          <AlertDescription>
            {gt(
              "On {instance}, it timed out {count, plural, one {{count} time} other {{count} times}} in a row writing titles, branch names or commit messages. Turn its reasoning off on the model server, or pick a faster model for background writing in Settings, Models.",
              { instance: notice.label, count: notice.timeouts },
            )}
          </AlertDescription>
          {canDismiss ? (
            <AlertAction>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void dismiss({
                    environmentId,
                    input: { instanceId: notice.instanceId, model: notice.model },
                  }).then(query.refresh)
                }
              >
                <T context="hide a notice">Dismiss</T>
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ))}
    </div>
  );
}
