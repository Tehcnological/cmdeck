import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CMDECK_WS_METHODS, type PendingWorkflowFile } from "@t3tools/contracts/fork";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, plural, part } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { awaitingApproval } from "./WorkflowApprovals.logic";
import { WorkflowPresetUpdates } from "./WorkflowPresetUpdates";

const pendingFiles = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:workflow-trust-pending",
  tag: CMDECK_WS_METHODS.workflowTrustPending,
  // Read again whenever the server loads workflow files or holds a refused save's helpers back.
  refreshTrigger: ({ environmentId }) => {
    const live = serverEnvironment.workflowsLive({ environmentId, input: {} });
    return Atom.make(
      (get) => Option.getOrUndefined(AsyncResult.value(get(live)))?.definition?.revision,
    );
  },
});

const approveFile = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:workflow-trust-approve",
  tag: CMDECK_WS_METHODS.workflowTrustApprove,
});

/** The workflows page's banners: files waiting for approval, then newer versions of installed presets. */
export function WorkflowApprovals({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return (
    <>
      <TrustApprovals environmentId={environmentId} />
      <WorkflowPresetUpdates environmentId={environmentId} />
    </>
  );
}

/** The "Needs approval" state (WI-1.06): files the server holds back until approved. */
function TrustApprovals({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const definitions = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  // Not readable without file read access: the banner then counts the held workflow files alone.
  const pending = useEnvironmentQuery(pendingFiles({ environmentId, input: {} }));
  const canRun = useAtomValue(approveFile.permissionAtom(environmentId));
  const canApprove = canRun && pending.error === null;
  const approve = useAtomCommand(approveFile, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = awaitingApproval(definitions.data?.files ?? [], pending.data?.files ?? null);
  if (count === 0) return null;
  const files = open ? (pending.data?.files ?? null) : null;

  const review = () => {
    // Read the files again each time they are opened: they may have changed since.
    pending.refresh();
    setError(null);
    setOpen(true);
  };

  const approveOne = async (file: PendingWorkflowFile) => {
    setBusy(true);
    const result = await approve({
      environmentId,
      input: { path: file.path, sha256: file.sha256 },
    });
    setBusy(false);
    // On a failure, most often the file changed after it was shown: show it again as it is now.
    pending.refresh();
    setError(
      result._tag === "Failure"
        ? gt`Not approved. The file may have changed: review it again.`
        : null,
    );
  };

  return (
    <div className="border-b px-4 py-3 sm:px-6">
      <Alert variant="warning">
        <ShieldAlertIcon />
        <AlertTitle>
          {gt`${plural({ count }, { one: part`${{ count }} workflow file needs approval`, other: part`${{ count }} workflow files need approval` })}`}
        </AlertTitle>
        <AlertDescription>
          <T>
            New or changed workflow files run with this server's full access, so they wait until you
            read and approve them. Changing an approved file needs approval again.
          </T>
          {canApprove ? null : (
            <p>
              <T>Approving needs terminal and file read access to this server.</T>
            </p>
          )}
          {canRun && pending.error !== null ? (
            <p className="text-destructive">{gt`Could not read the files to approve.`}</p>
          ) : null}
          {error === null ? null : <p className="text-destructive">{error}</p>}
        </AlertDescription>
        {canApprove ? (
          <AlertAction>
            <Button size="sm" variant="outline" disabled={busy} onClick={review}>
              <T context="read a workflow file before approving it">Review</T>
            </Button>
          </AlertAction>
        ) : null}
      </Alert>
      {files === null ? null : (
        <ul className="mt-3 max-h-[50dvh] space-y-3 overflow-y-auto overscroll-contain">
          {files.map((file) => (
            <li key={file.path} className="rounded-lg border">
              <div className="flex items-center gap-2 border-b px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-sm">{file.name}</span>
                <Button size="sm" disabled={busy} onClick={() => void approveOne(file)}>
                  <T>Approve</T>
                </Button>
              </div>
              <pre className="max-h-80 overflow-auto px-3 py-2 font-mono text-xs">
                {file.source}
              </pre>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
