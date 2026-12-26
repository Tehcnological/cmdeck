import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LocalEngineControlInput, LocalEngineStatus } from "@t3tools/contracts/fork";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { LocalEngineManager } from "./LocalEngineManager.ts";
import { toolkit, layer as toolLayer } from "./mcpTools.ts";

const fullAccess = ThreadId.make("thread:full-access");
const approval = ThreadId.make("thread:approval-required");
const shellOf = (threadId: ThreadId) =>
  liveThreadShell(threadId, {
    runtimeMode: threadId === approval ? "approval-required" : "full-access",
  });

const status: LocalEngineStatus = {
  kind: "lm-studio",
  supported: true,
  installed: true,
  running: true,
  managed: false,
  baseUrl: "http://127.0.0.1:1234/v1",
  launchConfig: {},
  capabilities: { pull: true, remove: false, loadUnload: true },
  models: [{ id: "qwen/qwen3-8b", loaded: true }],
  pulling: [],
  registeredServerId: "local-lm-studio",
  logs: ["a log line the tool never returns"],
};

const controlled: Array<LocalEngineControlInput> = [];

const layer = McpHttpServer.toolkitRegistration(toolkit, toolLayer).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shellOf(threadId)),
      getThreadRecords: (threadId) => Effect.succeed(idleThreadProjection(shellOf(threadId))),
    }),
  ),
  Layer.provide(
    Layer.mock(LocalEngineManager)({
      list: Effect.succeed({
        engines: [status, { ...status, kind: "mlx", supported: false, installed: false }],
        checkedAt: "2026-11-28T00:00:00.000Z",
      }),
      control: (input) =>
        Effect.sync(() => {
          controlled.push(input);
          return { engine: status, message: "Started LM Studio on port 1234." };
        }),
    }),
  ),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "local-engines-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "local-engines-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const callAs = (caller: ThreadId, name: string, args: Record<string, unknown>) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment-local-engines-test"),
      requestNamespace: "provider-session-local-engines-test",
      thread: {
        threadId: caller,
        providerSessionId: "provider-session-local-engines-test",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
      issuedAt: 1,
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

it.layer(layer)((it) => {
  it.effect("reports supported engines without their logs", () =>
    Effect.gen(function* () {
      const result = yield* callAs(approval, "local_engines_status", {});
      expect(result.isError).toBeFalsy();
      const text = JSON.stringify(result.structuredContent);
      expect(text).toContain("local-lm-studio");
      expect(text).not.toContain("mlx");
      expect(text).not.toContain("a log line");
    }),
  );

  it.effect("starts an engine for a full-access caller", () =>
    Effect.gen(function* () {
      controlled.length = 0;
      const result = yield* callAs(fullAccess, "local_engine_control", {
        kind: "lm-studio",
        action: "start",
      });
      expect(result.isError).toBeFalsy();
      expect(controlled).toEqual([{ kind: "lm-studio", action: "start" }]);
    }),
  );

  it.effect("refuses a caller that asks before every change", () =>
    Effect.gen(function* () {
      controlled.length = 0;
      const result = yield* callAs(approval, "local_engine_control", {
        kind: "lm-studio",
        action: "start",
      });
      expect(result.isError).toBe(true);
      expect(controlled).toEqual([]);
    }),
  );
});
