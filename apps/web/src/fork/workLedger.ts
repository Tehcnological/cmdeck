import { request } from "@t3tools/client-runtime/rpc";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, msg, plural, part } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { openWorkerThreadIds } from "./workLedger.logic";

const listWorkLedger = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:work-ledger-list",
  tag: CMDECK_WS_METHODS.workLedgerList,
});

const conductorChangeFamily = Atom.family((_key: string) => Atom.make(0));

/** Ticks when this client starts or stops a thread's conductor role. */
export const conductorChanges = (environmentId: EnvironmentId, threadId: ThreadId) =>
  conductorChangeFamily(JSON.stringify([environmentId, threadId]));

/** An open ledger reads the thread again, wherever the role was changed from. */
export function noteConductorChanged(threadRef: ScopedThreadRef): void {
  const changes = conductorChanges(threadRef.environmentId, threadRef.threadId);
  appAtomRegistry.set(changes, appAtomRegistry.get(changes) + 1);
}

/**
 * The thread's ledger. `revision` names the conductor's run state, so the ledger is read again
 * whenever the conductor wakes, which is when its workers report back.
 */
export const workLedgerQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:work-ledger",
  staleTimeMs: 0,
  execute: (input: { readonly threadId: ThreadId; readonly revision: string }) =>
    request(CMDECK_WS_METHODS.workLedgerList, { threadId: input.threadId }),
  refreshTrigger: ({ environmentId, input }) => conductorChanges(environmentId, input.threadId),
});

export const setConductor = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:work-ledger-set-conductor",
  tag: CMDECK_WS_METHODS.workLedgerSetConductor,
});

const stopConductorWorkers = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:work-ledger-stop-workers",
  tag: CMDECK_WS_METHODS.workLedgerStopWorkers,
});

/**
 * Before a conductor is archived, offers to stop the workers still on its open items. Archiving
 * goes ahead either way; the server still refuses it while a delegated worker runs.
 */
export async function offerToStopConductorWorkers(threadRef: ScopedThreadRef): Promise<void> {
  const localApi = readLocalApi();
  if (localApi === undefined) return;
  const ledger = await runAtomCommand(
    appAtomRegistry,
    listWorkLedger,
    { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } },
    { reportFailure: false },
  );
  if (ledger._tag === "Failure") return;
  const count = openWorkerThreadIds(ledger.value.items).length;
  if (count === 0) return;
  const m = await getMessages();
  const stop = await localApi.dialogs.confirm(
    m(
      msg`${plural({ count }, { one: part`This conductor has ${{ count }} worker on an open item. Stop it before archiving?`, other: part`This conductor has ${{ count }} workers on open items. Stop them before archiving?` })}`,
    ),
    { variant: "destructive" },
  );
  if (!stop) return;
  await runAtomCommand(
    appAtomRegistry,
    stopConductorWorkers,
    { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } },
    { reportFailure: true },
  );
}
