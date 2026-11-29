import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import {
  ForgetThreadMemoryInput,
  MemoryBulkEditInput,
  MemoryBulkEditResult,
  MemoryEditInput,
  MemoryEmbeddingsStatus,
  MemoryInjection,
  MemoryItem,
  MemoryItemIdInput,
  MemoryListInput,
  MemoryRememberInput,
  MemoryRevertInput,
  MemoryRevision,
  MemoryRpcError,
  SetThreadMemoryModeInput,
  ThreadForgetPreview,
  ThreadLearningBlock,
  ThreadMemoryMode,
  ThreadMemoryModeInput,
} from "./memory.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  memoryList: "cmdeck.memory.list",
  memoryRevisions: "cmdeck.memory.revisions",
  memoryEdit: "cmdeck.memory.edit",
  memoryRevert: "cmdeck.memory.revert",
  memoryPreviewEdit: "cmdeck.memory.previewEdit",
  memoryApplyEdit: "cmdeck.memory.applyEdit",
  memoryRemember: "cmdeck.memory.remember",
  memoryThreadMode: "cmdeck.memory.threadMode",
  memorySetThreadMode: "cmdeck.memory.setThreadMode",
  memoryInjections: "cmdeck.memory.injections",
  memoryEmbeddingsStatus: "cmdeck.memory.embeddingsStatus",
  memoryPreviewForgetThread: "cmdeck.memory.previewForgetThread",
  memoryForgetThread: "cmdeck.memory.forgetThread",
  memoryLearningBlocks: "cmdeck.memory.learningBlocks",
  memoryUnblockThread: "cmdeck.memory.unblockThread",
} as const;

const MemoryError = Schema.Union([MemoryRpcError, EnvironmentAuthorizationError]);

export const rpcs = [
  Rpc.make(methods.memoryList, {
    payload: MemoryListInput,
    success: Schema.Array(MemoryItem),
    error: MemoryError,
  }),
  Rpc.make(methods.memoryRevisions, {
    payload: MemoryItemIdInput,
    success: Schema.Array(MemoryRevision),
    error: MemoryError,
  }),
  Rpc.make(methods.memoryEdit, {
    payload: MemoryEditInput,
    success: MemoryItem,
    error: MemoryError,
  }),
  Rpc.make(methods.memoryRevert, {
    payload: MemoryRevertInput,
    success: MemoryItem,
    error: MemoryError,
  }),
  Rpc.make(methods.memoryPreviewEdit, {
    payload: MemoryBulkEditInput,
    success: MemoryBulkEditResult,
    error: MemoryError,
  }),
  Rpc.make(methods.memoryApplyEdit, {
    payload: MemoryBulkEditInput,
    success: MemoryBulkEditResult,
    error: MemoryError,
  }),
  Rpc.make(methods.memoryRemember, {
    payload: MemoryRememberInput,
    success: MemoryItem,
    error: MemoryError,
  }),
  Rpc.make(methods.memoryThreadMode, {
    payload: ThreadMemoryModeInput,
    success: Schema.Struct({ mode: ThreadMemoryMode }),
    error: MemoryError,
  }),
  Rpc.make(methods.memorySetThreadMode, {
    payload: SetThreadMemoryModeInput,
    success: Schema.Struct({ mode: ThreadMemoryMode }),
    error: MemoryError,
  }),
  Rpc.make(methods.memoryInjections, {
    payload: ThreadMemoryModeInput,
    success: Schema.Array(MemoryInjection),
    error: MemoryError,
  }),
  Rpc.make(methods.memoryEmbeddingsStatus, {
    payload: Schema.Struct({}),
    success: MemoryEmbeddingsStatus,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(methods.memoryPreviewForgetThread, {
    payload: ThreadMemoryModeInput,
    success: ThreadForgetPreview,
    error: MemoryError,
  }),
  Rpc.make(methods.memoryForgetThread, {
    payload: ForgetThreadMemoryInput,
    success: Schema.Array(MemoryItem),
    error: MemoryError,
  }),
  Rpc.make(methods.memoryLearningBlocks, {
    payload: Schema.Struct({}),
    success: Schema.Array(ThreadLearningBlock),
    error: MemoryError,
  }),
  Rpc.make(methods.memoryUnblockThread, {
    payload: ThreadMemoryModeInput,
    success: Schema.Struct({}),
    error: MemoryError,
  }),
] as const;

export const readScopes = {
  [methods.memoryList]: AuthOrchestrationReadScope,
  [methods.memoryRevisions]: AuthOrchestrationReadScope,
  [methods.memoryPreviewEdit]: AuthOrchestrationReadScope,
  [methods.memoryThreadMode]: AuthOrchestrationReadScope,
  [methods.memoryInjections]: AuthOrchestrationReadScope,
  [methods.memoryEmbeddingsStatus]: AuthOrchestrationReadScope,
  [methods.memoryPreviewForgetThread]: AuthOrchestrationReadScope,
  [methods.memoryLearningBlocks]: AuthOrchestrationReadScope,
} as const;

export const scopes = {
  // Memory is what agents are told every turn, so changing it is a settings write.
  [methods.memoryEdit]: AuthSettingsWriteScope,
  [methods.memoryRevert]: AuthSettingsWriteScope,
  [methods.memoryApplyEdit]: AuthSettingsWriteScope,
  // Deleting what a thread taught, and letting it teach again, are edits of that memory too.
  [methods.memoryForgetThread]: AuthSettingsWriteScope,
  [methods.memoryUnblockThread]: AuthSettingsWriteScope,
  // Acting in one thread, as sending it a message does.
  [methods.memoryRemember]: AuthOrchestrationOperateScope,
  [methods.memorySetThreadMode]: AuthOrchestrationOperateScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
