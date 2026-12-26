// Starts a workflow preset from a thread. Outside clients and the CLI use `t3_workflow`,
// which threads do not see; this is its `start` alone, behind the same gate.
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { WorkflowRun, WorkflowStep } from "../../workflows/WorkflowStore.ts";

const WorkflowStartTool = Tool.make("t3_workflow_start", {
  description:
    "Start a CMDeck workflow run, such as the code-review, auto-improvement or ops-mission-control preset, when the user asks for one by name. `input` is the workflow's payload: code-review takes `project` (folder or id) and `url` (the pull request); auto-improvement takes `project`, `objective`, `metric`, `direction` and `allow`; ops-mission-control takes `title` and `evidence`. The same `idempotencyKey` returns the same run. The run continues on its own; the user follows it in Settings > Workflows.",
  parameters: Schema.Struct({
    workflow: TrimmedNonEmptyString,
    input: Schema.optional(Schema.Json),
    idempotencyKey: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({ run: WorkflowRun, steps: Schema.Array(WorkflowStep) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    Workflows.Workflows,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Start a workflow run")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const toolkit = Toolkit.make(WorkflowStartTool);

const refused = (error: Workflows.WorkflowError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(toolkit, {
  // A run picks its own modes, so only a caller at the broadest modes may start one.
  t3_workflow_start: McpToolAccess.writesOwnerWork("start workflow runs", (input) =>
    Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const { runId } = yield* workflows
        .start(input.workflow, input.input === undefined ? {} : input.input, {
          idempotencyKey: input.idempotencyKey,
        })
        .pipe(Effect.mapError(refused));
      const { run, steps } = yield* workflows.get(runId).pipe(Effect.mapError(refused));
      return { run, steps };
    }),
  ),
});

export const register = (registration: typeof toolkitRegistration) => registration(toolkit, layer);
