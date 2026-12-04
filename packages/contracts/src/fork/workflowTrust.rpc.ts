import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import { WorkflowDefinitionChangeResult } from "../workflow.ts";
import type { ForkRpcScopes } from "./rpc.ts";
import {
  WorkflowPresetInstallInput,
  WorkflowPresetStatusInput,
  WorkflowPresetStatusResult,
  WorkflowPresetUpdateInput,
  WorkflowPresetUpdateResult,
  WorkflowStartInput,
  WorkflowStartResult,
  WorkflowTrustApproveInput,
  WorkflowTrustError,
  WorkflowTrustPendingResult,
} from "./workflowTrust.ts";

export const methods = {
  workflowTrustPending: "cmdeck.workflowTrust.pending",
  workflowTrustApprove: "cmdeck.workflowTrust.approve",
  workflowPresetInstall: "cmdeck.workflowPreset.install",
  workflowPresetStatus: "cmdeck.workflowPreset.status",
  workflowPresetUpdate: "cmdeck.workflowPreset.update",
  workflowStart: "cmdeck.workflow.start",
} as const;

export const rpcs = [
  Rpc.make(methods.workflowTrustPending, {
    payload: Schema.Struct({}),
    success: WorkflowTrustPendingResult,
    error: Schema.Union([WorkflowTrustError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(methods.workflowTrustApprove, {
    payload: WorkflowTrustApproveInput,
    success: Schema.Struct({}),
    error: Schema.Union([WorkflowTrustError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(methods.workflowPresetInstall, {
    payload: WorkflowPresetInstallInput,
    success: WorkflowDefinitionChangeResult,
    error: Schema.Union([WorkflowTrustError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(methods.workflowPresetStatus, {
    payload: WorkflowPresetStatusInput,
    success: WorkflowPresetStatusResult,
    error: Schema.Union([WorkflowTrustError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(methods.workflowPresetUpdate, {
    payload: WorkflowPresetUpdateInput,
    success: WorkflowPresetUpdateResult,
    error: Schema.Union([WorkflowTrustError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(methods.workflowStart, {
    payload: WorkflowStartInput,
    success: WorkflowStartResult,
    error: Schema.Union([WorkflowTrustError, EnvironmentAuthorizationError]),
  }),
] as const;

export const readScopes = {
  // A review returns the installed file's text in its diff.
  [methods.workflowPresetStatus]: AuthFilesystemReadScope,
  // Returns each file's source, as reading a definition does. Read by the Workflows banner's query.
  [methods.workflowTrustPending]: AuthFilesystemReadScope,
} as const;

export const scopes = {
  // Approving or installing a file lets the server run it, as saving one in the editor does.
  [methods.workflowTrustApprove]: AuthTerminalOperateScope,
  [methods.workflowPresetInstall]: AuthTerminalOperateScope,
  [methods.workflowPresetUpdate]: AuthTerminalOperateScope,
  // A run picks its own modes, so starting one is full access, as t3_workflow_start requires.
  [methods.workflowStart]: AuthTerminalOperateScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
