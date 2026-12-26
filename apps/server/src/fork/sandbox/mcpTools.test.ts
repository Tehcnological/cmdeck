import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { ContainerSandbox } from "./ContainerSandbox.ts";
import { toolkit as SandboxToolkit, layer as sandboxToolLayer } from "./mcpTools.ts";

const caller = ThreadId.make("thread:caller");

const layer = McpHttpServer.toolkitRegistration(SandboxToolkit, sandboxToolLayer).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
      getThreadRecords: (threadId) =>
        Effect.succeed(idleThreadProjection(liveThreadShell(threadId))),
    }),
  ),
  Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
  Layer.provide(
    Layer.mock(ContainerSandbox)({
      // A stored row written around configure: the image is only blank space.
      status: () =>
        Effect.succeed({
          recipe: {
            runtime: "docker",
            ociRuntime: null,
            image: "  ",
            network: "none",
            cpus: null,
            memory: null,
            mounts: [],
            env: [],
          },
          ready: false,
          runtimes: [
            { kind: "docker", available: true, reason: null, ociRuntimes: ["runc"] },
            {
              kind: "apple",
              available: false,
              reason: "Apple container runs only on macOS.",
              ociRuntimes: [],
            },
          ],
          projects: [],
          thread: { threadId: caller, mode: "on", sandboxed: true },
        }),
    }),
  ),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "sandbox-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "sandbox-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const callStatus = McpServer.McpServer.pipe(
  Effect.flatMap((server) => server.callTool({ name: "sandbox_status", arguments: {} })),
  Effect.provideService(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment-sandbox-test"),
    requestNamespace: "provider-session-sandbox-test",
    thread: {
      threadId: caller,
      providerSessionId: "provider-session-sandbox-test",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    },
    client: undefined,
    capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
    issuedAt: 1,
  }),
  Effect.provideService(McpSchema.McpServerClient, client),
);

it.layer(layer)((it) => {
  it.effect("gives the reason a launch would refuse with, even for a blank-space image", () =>
    Effect.gen(function* () {
      const result = yield* callStatus;
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        sandboxed: true,
        ready: false,
        reason: "Choose a container image in Settings first.",
      });
    }),
  );
});
