import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../baseSchemas.ts";
import { WorkflowDefinitionProblem } from "../workflow.ts";

/** The problem a workflow file shows until its bytes are approved; clients match it to offer approval. */
export const WORKFLOW_NEEDS_APPROVAL =
  "Needs approval: this file is new or changed, so it does not run until you approve it in Workflows.";

/** A workflow file the server does not run until a person approves these exact bytes. */
export const PendingWorkflowFile = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  sha256: Schema.String,
  /** The bytes being approved, as text, so what a person reads is what the hash covers. */
  source: Schema.String,
});
export type PendingWorkflowFile = typeof PendingWorkflowFile.Type;

export const WorkflowTrustPendingResult = Schema.Struct({
  files: Schema.Array(PendingWorkflowFile),
});
export type WorkflowTrustPendingResult = typeof WorkflowTrustPendingResult.Type;

export const WorkflowTrustApproveInput = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
});
export type WorkflowTrustApproveInput = typeof WorkflowTrustApproveInput.Type;

export const WorkflowPresetInstallInput = Schema.Struct({ id: Schema.String });
export type WorkflowPresetInstallInput = typeof WorkflowPresetInstallInput.Type;

/**
 * An installed preset against the one this server ships: `outdated` is an older bundled version no
 * one changed, `modified` was changed after CMDeck wrote it, `unknown` predates that record.
 */
export const WorkflowPresetState = Schema.Literals([
  "missing",
  "current",
  "outdated",
  "modified",
  "unknown",
]);
export type WorkflowPresetState = typeof WorkflowPresetState.Type;

export const WorkflowPresetStatus = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  state: WorkflowPresetState,
  /** A person chose to keep their file over this bundled version. */
  kept: Schema.Boolean,
});
export type WorkflowPresetStatus = typeof WorkflowPresetStatus.Type;

export const WorkflowPresetReview = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** The installed file's hash; updating only replaces these exact bytes. */
  sha256: Schema.String,
  /** Unified diff from the installed file to the bundled one. */
  patch: Schema.String,
});
export type WorkflowPresetReview = typeof WorkflowPresetReview.Type;

/** `review` names a preset to diff against its installed file. */
export const WorkflowPresetStatusInput = Schema.Struct({ review: Schema.optional(Schema.String) });
export type WorkflowPresetStatusInput = typeof WorkflowPresetStatusInput.Type;

export const WorkflowPresetStatusResult = Schema.Struct({
  presets: Schema.Array(WorkflowPresetStatus),
  review: Schema.optional(WorkflowPresetReview),
});
export type WorkflowPresetStatusResult = typeof WorkflowPresetStatusResult.Type;

/** "update" replaces the reviewed file, keeping a backup; "keep" stops offering this version. */
export const WorkflowPresetUpdateInput = Schema.Struct({
  id: Schema.String,
  sha256: Schema.String,
  choice: Schema.Literals(["update", "keep"]),
});
export type WorkflowPresetUpdateInput = typeof WorkflowPresetUpdateInput.Type;

export const WorkflowPresetUpdateResult = Schema.Struct({
  /** Where the replaced file was copied. */
  backup: Schema.optional(Schema.String),
  /** Why the new version does not run yet, if it does not. */
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type WorkflowPresetUpdateResult = typeof WorkflowPresetUpdateResult.Type;

/** Starts a run as `t3_workflow_start` does. The same key returns the same run. */
export const WorkflowStartInput = Schema.Struct({
  workflow: TrimmedNonEmptyString,
  input: Schema.Json,
  idempotencyKey: TrimmedNonEmptyString,
});
export type WorkflowStartInput = typeof WorkflowStartInput.Type;

export const WorkflowStartResult = Schema.Struct({ runId: Schema.String });
export type WorkflowStartResult = typeof WorkflowStartResult.Type;

export class WorkflowTrustError extends Schema.TaggedError<WorkflowTrustError>()(
  "WorkflowTrustError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}
