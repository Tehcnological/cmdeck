import {
  CMDECK_WS_METHODS,
  type ForkRpcModuleHandlers,
  WorkflowTrustError,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { WorkflowDefinitions } from "../../workflows/WorkflowRuntime.ts";
import { Workflows } from "../../workflows/Workflows.ts";
import { makeWorkflowPresets } from "../presets/install.ts";
import { WorkflowTrust } from "./WorkflowTrust.ts";

export const handlers = Effect.gen(function* () {
  const trust = yield* Effect.serviceOption(WorkflowTrust);
  const workflows = yield* Effect.serviceOption(Workflows);
  const presets = Option.map(
    Option.all({
      trust,
      definitions: yield* Effect.serviceOption(WorkflowDefinitions),
      sql: yield* Effect.serviceOption(SqlClient.SqlClient),
      fileSystem: yield* Effect.serviceOption(FileSystem.FileSystem),
      path: yield* Effect.serviceOption(Path.Path),
    }),
    (deps) => makeWorkflowPresets(deps),
  );
  const noTrust = Effect.fail(new WorkflowTrustError({ reason: "Workflows are not available." }));
  return {
    [CMDECK_WS_METHODS.workflowTrustPending]: () =>
      Option.isSome(trust) ? Effect.map(trust.value.pending, (files) => ({ files })) : noTrust,
    [CMDECK_WS_METHODS.workflowTrustApprove]: (input) =>
      Option.isSome(trust) ? Effect.as(trust.value.approve(input.path, input.sha256), {}) : noTrust,
    [CMDECK_WS_METHODS.workflowPresetInstall]: (input) =>
      Option.isSome(presets) ? presets.value.install(input.id) : noTrust,
    [CMDECK_WS_METHODS.workflowPresetStatus]: (input) =>
      Option.isSome(presets) ? presets.value.status(input.review) : noTrust,
    [CMDECK_WS_METHODS.workflowPresetUpdate]: (input) =>
      Option.isSome(presets) ? presets.value.update(input.id, input.sha256, input.choice) : noTrust,
    // The same service call as t3_workflow_start and `cmdeck workflow start`.
    [CMDECK_WS_METHODS.workflowStart]: (input) =>
      Option.isSome(workflows)
        ? workflows.value
            .start(input.workflow, input.input, { idempotencyKey: input.idempotencyKey })
            .pipe(Effect.mapError((error) => new WorkflowTrustError({ reason: error.message })))
        : noTrust,
  } satisfies ForkRpcModuleHandlers<"workflowTrust">;
});
