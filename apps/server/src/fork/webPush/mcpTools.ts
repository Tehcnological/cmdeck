import type { WebPushError } from "@t3tools/contracts/fork";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { errorTag } from "@t3tools/shared/errorTag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { WebPush } from "./WebPush.ts";

const WebPushTool = Tool.make("web_push", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
  description:
    "Read whether Web Push phone notifications are on, or, when the user asks, turn them on or off (enabled). Off forgets every subscribed device; each subscribes again in Settings after it is back on. Notifications carry a title and thread, never message text.",
  parameters: Schema.Struct({
    enabled: Schema.optionalKey(Schema.Boolean).annotate({
      description: "Omit to read. true turns Web Push on, false turns it off.",
    }),
  }),
  success: Schema.Struct({ enabled: Schema.Boolean, message: Schema.String }),
})
  .annotate(Tool.Title, "Web Push notifications")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const toolkit = Toolkit.make(WebPushTool);

// Built with the server's context: a runtime without Web Push (a tool-list test) refuses calls.
export const layer = McpToolAccess.toLayer(
  toolkit,
  Effect.gen(function* () {
    const webPush = yield* Effect.serviceOption(WebPush);
    const withWebPush = (
      use: (
        service: WebPush["Service"],
      ) => Effect.Effect<{ readonly enabled: boolean }, WebPushError>,
    ) =>
      Option.match(webPush, {
        onNone: () =>
          Effect.fail(
            new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Web Push is not available on this server.",
            }),
          ),
        onSome: (service) =>
          use(service).pipe(
            Effect.map(({ enabled }) => ({
              enabled,
              message: enabled
                ? "Web Push is on. Devices subscribe in Settings > General > Web Push."
                : "Web Push is off.",
            })),
            Effect.tapError((cause) =>
              Effect.logWarning("web-push.toggle-failed", { errorTag: errorTag(cause) }),
            ),
            Effect.mapError(
              () =>
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Could not change Web Push.",
                }),
            ),
          ),
      });

    return {
      web_push: McpToolAccess.either(
        (input) => input.enabled === undefined,
        McpToolAccess.reads(() => withWebPush((service) => service.status)),
        McpToolAccess.writesEnvironment(({ enabled }) =>
          withWebPush((service) => service.setEnabled(enabled === true)),
        ),
      ),
    } satisfies McpToolAccess.Handlers<typeof toolkit.tools>;
  }),
);

export const register = (registration: typeof toolkitRegistration) => registration(toolkit, layer);
