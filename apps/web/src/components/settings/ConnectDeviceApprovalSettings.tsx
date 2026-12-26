import { type AccessPairingLink } from "@t3tools/client-runtime/environment-access";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as DateTime from "effect/DateTime";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import type { ServerPairingLinkRecord } from "~/environments/primary";
import { useClientSettings } from "../../hooks/useSettings";
import { authEnvironment } from "~/state/auth";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AccessScopeSummary } from "./AuthorizedClientsSettings";
import { describeConnectDeviceClient, formatAccessTimestamp } from "./ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsSection } from "./settingsLayout";

function reportFailure(
  title: string,
  result: Parameters<typeof isAtomCommandInterrupted>[0],
  m: M,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : m(msg("An error occurred.")),
    }),
  );
}

const NO_PAIRING_REQUESTS: ReadonlyArray<ServerPairingLinkRecord> = [];

export function ConnectDeviceApprovalSettings({
  environmentId,
  requests,
  pairingRequests = NO_PAIRING_REQUESTS,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly requests: ReadonlyArray<AccessPairingLink>;
  /** Devices waiting on a direct pairing link. */
  readonly pairingRequests?: ReadonlyArray<ServerPairingLinkRecord>;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const [busyId, setBusyId] = useState<string | null>(null);

  const run = async (id: string, action: () => Promise<void>) => {
    setBusyId(id);
    await action();
    setBusyId(null);
  };
  const answerButtons = (id: string) => (
    <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
      <Button
        size="xs"
        variant="destructive-outline"
        disabled={!canWrite || busyId === id}
        onClick={() =>
          void run(id, async () =>
            reportFailure(
              gt`Could not deny the device`,
              await deny({ environmentId, input: { id } }),
              resolve,
            ),
          )
        }
      >
        <T>Deny</T>
      </Button>
      <Button
        size="xs"
        disabled={!canWrite || busyId === id}
        onClick={() =>
          void run(id, async () =>
            reportFailure(
              gt`Could not approve the device`,
              await approve({ environmentId, input: { pairingLinkId: id } }),
              resolve,
            ),
          )
        }
      >
        {busyId === id ? gt`Saving…` : gt`Approve`}
      </Button>
    </div>
  );

  return (
    <SettingsSection id="connect-devices" title={gt`Device approval`}>
      {pairingRequests.map((link) => {
        const request = link.pairingRequest;
        if (!request) return null;
        const device = describeConnectDeviceClient(request, resolve);
        const askedAt = formatAccessTimestamp(
          DateTime.formatIso(request.requestedAt),
          timestampFormat,
        );
        return (
          <div key={link.id} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium text-foreground">
                  <T>
                    Waiting for approval · <Var>{device}</Var>
                  </T>
                </p>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Asked at <Var>{askedAt}</Var> with a pairing link. Approve only if you are
                    pairing this device.
                  </T>
                  <span aria-hidden> · </span>
                  <AccessScopeSummary scopes={link.scopes} label={gt`Requested scopes`} />
                </p>
              </div>
              {answerButtons(link.id)}
            </div>
          </div>
        );
      })}
      {requests.map((request) => {
        const connectRequest = request.connectDeviceRequest;
        if (!connectRequest) return null;
        return (
          <div key={request.id} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium text-foreground">
                  <T>
                    Waiting for approval ·{" "}
                    <span className="font-mono tabular-nums">
                      <Var>{connectRequest.verificationCode}</Var>
                    </span>
                  </T>
                </p>
                <p className="text-xs text-muted-foreground">
                  <T>
                    <Var>{describeConnectDeviceClient(connectRequest, resolve)}</Var>. Approve only
                    if the device in front of you shows this code.
                  </T>
                </p>
              </div>
              {answerButtons(request.id)}
            </div>
          </div>
        );
      })}
    </SettingsSection>
  );
}
