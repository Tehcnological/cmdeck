import {
  LocalEngineControlInput,
  type LocalEngineError,
  LocalEngineModelInput,
  type LocalEngineStatus,
} from "@t3tools/contracts/fork";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { LocalEngineManager } from "./LocalEngineManager.ts";

const EngineSummary = Schema.Struct({
  kind: Schema.String,
  installed: Schema.Boolean,
  running: Schema.Boolean,
  startedByCmdeck: Schema.Boolean,
  baseUrl: Schema.String,
  models: Schema.Array(Schema.Struct({ id: Schema.String, loaded: Schema.Boolean })),
  pulling: Schema.Array(Schema.String),
  inferenceServerId: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
});

const ActionResult = Schema.Struct({ message: Schema.String, engine: EngineSummary });

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const StatusTool = Tool.make("local_engines_status", {
  ...shared,
  description:
    "Local model engines on this server's machine (LM Studio, Ollama, llama.cpp, MLX, Unsloth Studio): installed, running, their models and the inference server each registers as.",
  success: Schema.Struct({ engines: Schema.Array(EngineSummary) }),
})
  .annotate(Tool.Title, "Local engine status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ControlTool = Tool.make("local_engine_control", {
  ...shared,
  description:
    "Start, stop or restart a local model engine with the launch settings the user saved. A started engine registers as an inference server, except Unsloth Studio, which the user adds with its API key in Settings. Use only when the user asks.",
  parameters: LocalEngineControlInput,
  success: ActionResult,
})
  .annotate(Tool.Title, "Start or stop a local engine")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const ModelTool = Tool.make("local_engine_model", {
  ...shared,
  description:
    "Pull (download), remove, load or unload a model in LM Studio or Ollama; load or unload one in Unsloth Studio. A pull downloads from the internet and runs in the background; check local_engines_status for progress. Use only when the user asks for that model.",
  parameters: LocalEngineModelInput,
  success: ActionResult,
})
  .annotate(Tool.Title, "Manage a local engine's models")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const toolkit = Toolkit.make(StatusTool, ControlTool, ModelTool);

const summary = (engine: LocalEngineStatus) => ({
  kind: engine.kind,
  installed: engine.installed,
  running: engine.running,
  startedByCmdeck: engine.managed,
  baseUrl: engine.baseUrl,
  models: engine.models.map(({ id, loaded }) => ({ id, loaded })),
  pulling: engine.pulling,
  inferenceServerId: engine.registeredServerId ?? null,
  lastError: engine.lastError ?? null,
});

const unavailable = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Local engines are not available on this server.",
});
const asFailure = Effect.mapError(
  (error: LocalEngineError) =>
    new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail }),
);

// Starting host processes and downloading models change this environment, so only a full-access
// caller may; the launch settings themselves (extra arguments) stay a Settings action for the user.
export const layer = McpToolAccess.toLayer(
  toolkit,
  Effect.gen(function* () {
    const engines = yield* Effect.serviceOption(LocalEngineManager);
    return {
      local_engines_status: McpToolAccess.reads(() =>
        Option.isNone(engines)
          ? Effect.fail(unavailable)
          : engines.value.list.pipe(
              Effect.map((list) => ({
                engines: list.engines.filter((engine) => engine.supported).map(summary),
              })),
            ),
      ),
      local_engine_control: McpToolAccess.writesEnvironment((input) =>
        Option.isNone(engines)
          ? Effect.fail(unavailable)
          : engines.value.control(input).pipe(
              Effect.map((result) => ({ message: result.message, engine: summary(result.engine) })),
              asFailure,
            ),
      ),
      local_engine_model: McpToolAccess.writesEnvironment((input) =>
        Option.isNone(engines)
          ? Effect.fail(unavailable)
          : engines.value.model(input).pipe(
              Effect.map((result) => ({ message: result.message, engine: summary(result.engine) })),
              asFailure,
            ),
      ),
    } satisfies McpToolAccess.Handlers<typeof toolkit.tools>;
  }),
);

export const register = (registration: typeof toolkitRegistration) => registration(toolkit, layer);
