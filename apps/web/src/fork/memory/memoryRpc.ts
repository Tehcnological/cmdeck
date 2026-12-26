import {
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells } from "../../state/threads";

/** Changes when the thread's latest run starts or ends, not while it streams. */
export const latestRunKey = (shell: EnvironmentThreadShell | null) =>
  shell?.latestRun == null ? null : `${shell.latestRun.runId}:${shell.latestRun.status}`;

const latestRunSignal = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  const ref = scopeThreadRef(environmentId, threadId);
  return Atom.make((get) => latestRunKey(get(environmentThreadShells.quietThreadShellAtom(ref))));
});

/**
 * A turn records the memory it was given as it starts and may teach some as it ends, so an open
 * memory panel reads its thread again then.
 */
const onThreadRun = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly threadId: ThreadId };
}) => latestRunSignal(JSON.stringify([target.environmentId, target.input.threadId]));

export const memoryList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-list",
  tag: CMDECK_WS_METHODS.memoryList,
  staleTimeMs: 0,
});

export const memoryRevisions = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-revisions",
  tag: CMDECK_WS_METHODS.memoryRevisions,
  staleTimeMs: 0,
});

export const threadMemoryMode = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-thread-mode",
  tag: CMDECK_WS_METHODS.memoryThreadMode,
  staleTimeMs: 0,
  // A turn's agent can change it with `memory_mode`.
  refreshTrigger: onThreadRun,
});

export const threadMemoryInjections = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-injections",
  tag: CMDECK_WS_METHODS.memoryInjections,
  staleTimeMs: 0,
  refreshTrigger: onThreadRun,
});

export const editMemory = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-edit",
  tag: CMDECK_WS_METHODS.memoryEdit,
});

export const revertMemory = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-revert",
  tag: CMDECK_WS_METHODS.memoryRevert,
});

/** A bulk edit's preview: it writes nothing, so it is read like any other query. */
export const memoryEditPreview = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-preview-edit",
  tag: CMDECK_WS_METHODS.memoryPreviewEdit,
  staleTimeMs: 0,
});

export const applyMemoryEdit = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-apply-edit",
  tag: CMDECK_WS_METHODS.memoryApplyEdit,
});

export const rememberMemory = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-remember",
  tag: CMDECK_WS_METHODS.memoryRemember,
});

export const setThreadMemoryMode = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-set-thread-mode",
  tag: CMDECK_WS_METHODS.memorySetThreadMode,
});

/** Everything a thread taught, and its learning block: read again whenever the forget dialog opens. */
export const threadForgetPreview = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-preview-forget-thread",
  tag: CMDECK_WS_METHODS.memoryPreviewForgetThread,
  staleTimeMs: 0,
  refreshTrigger: onThreadRun,
});

/** After a forget or a /remember: the thread's taught list and its turns' memory changed. */
export function refreshThreadMemory(environmentId: EnvironmentId, threadId: ThreadId) {
  appAtomRegistry.refresh(threadForgetPreview({ environmentId, input: { threadId } }));
  appAtomRegistry.refresh(threadMemoryInjections({ environmentId, input: { threadId } }));
}

export const forgetThreadMemory = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-forget-thread",
  tag: CMDECK_WS_METHODS.memoryForgetThread,
});

export const memoryLearningBlocks = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-learning-blocks",
  tag: CMDECK_WS_METHODS.memoryLearningBlocks,
  staleTimeMs: 0,
});

export const unblockThreadLearning = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-unblock-thread",
  tag: CMDECK_WS_METHODS.memoryUnblockThread,
});
