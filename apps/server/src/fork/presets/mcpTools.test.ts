import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import * as PresetTools from "./mcpTools.ts";

const fullAccess = ThreadId.make("thread:full-access");
const supervised = ThreadId.make("thread:approval-required");
const planning = ThreadId.make("thread:plan");

const run = {
  runId: "run-1",
  workflow: "code-review",
  version: 1,
  title: "review pr-5",
  status: "running" as const,
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
  endedAt: null,
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "preset-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "preset-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const scopeOf = (threadId: ThreadId | undefined): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:presets"),
  requestNamespace: "provider:presets",
  thread:
    threadId === undefined
      ? undefined
      : {
          threadId,
          providerSessionId: `provider:${threadId}`,
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
  client:
    threadId === undefined
      ? { sessionId: "session-1", label: "t3 CLI", access: "full-access" }
      : undefined,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
});

const withCaller =
  (threadId: ThreadId | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(threadId)),
      Effect.provideService(McpSchema.McpServerClient, client),
    );

const started: Array<{ workflow: string; input: unknown; key: string }> = [];

const layer = PresetTools.register(McpHttpServer.toolkitRegistration).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed(
          liveThreadShell(threadId, {
            runtimeMode: threadId === supervised ? "approval-required" : "full-access",
            interactionMode: threadId === planning ? "plan" : "default",
          }),
        ),
    }),
  ),
  Layer.provide(
    Layer.mock(Workflows.Workflows)({
      start: (workflow, input, options) =>
        Effect.sync(() => {
          started.push({ workflow, input, key: options.idempotencyKey });
          return { runId: "run-1" };
        }),
      get: () => Effect.succeed({ run, steps: [], references: [], questions: [] }),
    }),
  ),
);

const start = (threadId: ThreadId | undefined) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) =>
      server.callTool({
        name: "t3_workflow_start",
        arguments: {
          workflow: "code-review",
          input: { project: "acme-app", url: "https://github.com/acme/app/pull/5" },
          idempotencyKey: "pr-5",
        },
      }),
    ),
    withCaller(threadId),
  );

it.layer(layer)((it) => {
  it.effect("a thread at full access starts a workflow run", () =>
    Effect.gen(function* () {
      started.length = 0;
      const result = yield* start(fullAccess);
      expect(result.isError).toBe(false);
      expect(result.structuredContent).toMatchObject({ run: { runId: "run-1" } });
      expect(started).toEqual([
        {
          workflow: "code-review",
          input: { project: "acme-app", url: "https://github.com/acme/app/pull/5" },
          key: "pr-5",
        },
      ]);
    }),
  );

  it.effect("a thread below the broadest modes cannot start one, since a run picks its own", () =>
    Effect.gen(function* () {
      started.length = 0;
      for (const threadId of [supervised, planning]) {
        const result = yield* start(threadId);
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain("capability_denied");
      }
      expect(started).toEqual([]);
    }),
  );

  it.effect("outside clients start runs with t3_workflow, so they do not see this tool", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(start(undefined));
      expect(error.message).toBe("Tool 't3_workflow_start' not found");
    }),
  );
});
