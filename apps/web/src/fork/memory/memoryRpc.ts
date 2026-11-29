import {
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS, type EnvironmentId, type ThreadId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";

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
});

export const threadMemoryInjections = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:memory-injections",
  tag: CMDECK_WS_METHODS.memoryInjections,
  staleTimeMs: 0,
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
});

/** After a forget, both the thread's taught list and the memory its turns were given changed. */
export function refreshForgottenThread(environmentId: EnvironmentId, threadId: ThreadId) {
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
