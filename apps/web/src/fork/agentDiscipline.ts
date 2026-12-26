import { request } from "@t3tools/client-runtime/rpc";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const draftCapChangeFamily = Atom.family((_key: string) => Atom.make(0));

const draftCapChanges = (environmentId: EnvironmentId, threadId: ThreadId) =>
  draftCapChangeFamily(JSON.stringify([environmentId, threadId]));

/** The cap a new-thread draft picked, which the server holds until its thread has a cap tag. */
export const draftSubagentCapQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:draft-subagent-cap",
  staleTimeMs: 60_000,
  execute: (input: { readonly threadId: ThreadId }) =>
    request(CMDECK_WS_METHODS.agentDisciplineDraftCap, { threadId: input.threadId }),
  refreshTrigger: ({ environmentId, input }) => draftCapChanges(environmentId, input.threadId),
});

export const setDraftSubagentCap = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:set-draft-subagent-cap",
  tag: CMDECK_WS_METHODS.agentDisciplineSetDraftCap,
});

export function noteDraftSubagentCapChanged(environmentId: EnvironmentId, threadId: ThreadId) {
  const changes = draftCapChanges(environmentId, threadId);
  appAtomRegistry.set(changes, appAtomRegistry.get(changes) + 1);
}
