import { LocalModelsSetInput, LocalModelsSetResult } from "@t3tools/contracts/fork";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { errorTag } from "@t3tools/shared/errorTag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { LocalModels } from "./LocalModels.ts";

const SetTool = Tool.make("local_models_set", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
  description:
    "Turn local models on or off for this environment. Off frees the GPU: CMDeck sends none of its own background requests (titles, commit text, decisions) to local models and unloads the models it loaded; engines keep running. On lets them load again on first use. Use only when the user asks.",
  parameters: LocalModelsSetInput,
  success: LocalModelsSetResult,
})
  .annotate(Tool.Title, "Turn local models on or off")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const toolkit = Toolkit.make(SetTool);

const asFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("local-models.set-failed", { errorTag: errorTag(cause) }),
    ),
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Could not save the local models setting.",
        }),
    ),
  );

export const layer = McpToolAccess.toLayer(
  toolkit,
  Effect.gen(function* () {
    const localModels = yield* Effect.serviceOption(LocalModels);
    return {
      local_models_set: McpToolAccess.writesEnvironment(({ enabled }) =>
        Option.isNone(localModels)
          ? Effect.fail(
              new OrchestratorMcpFailure({
                code: "capability_denied",
                message: "The local models switch is not available on this server.",
              }),
            )
          : localModels.value.setEnabled(enabled).pipe(asFailure),
      ),
    } satisfies McpToolAccess.Handlers<typeof toolkit.tools>;
  }),
);

export const register = (registration: typeof toolkitRegistration) => registration(toolkit, layer);
