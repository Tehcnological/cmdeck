// oxlint-disable t3code/no-mock-soup-in-tests -- Isolated unit test of web_push environment-write authorization.
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { WebPush } from "./WebPush.ts";
import { toolkit as WebPushToolkit, layer as webPushToolLayer } from "./mcpTools.ts";

const threads: Record<
  string,
  { readonly runtimeMode: RuntimeMode; readonly interactionMode: ProviderInteractionMode }
> = {
  "thread:full-access": { runtimeMode: "full-access", interactionMode: "default" },
  "thread:auto": { runtimeMode: "auto", interactionMode: "default" },
  "thread:auto-accept-edits": { runtimeMode: "auto-accept-edits", interactionMode: "default" },
  "thread:approval-required": { runtimeMode: "approval-required", interactionMode: "default" },
  "thread:plan": { runtimeMode: "full-access", interactionMode: "plan" },
};

const shellOf = (threadId: ThreadId) => {
  const modes = threads[threadId] ?? {
    runtimeMode: "approval-required",
    interactionMode: "default",
  };
  return liveThreadShell(threadId, modes);
};

const toggles: Array<boolean> = [];

const layer = McpHttpServer.toolkitRegistration(WebPushToolkit, webPushToolLayer).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shellOf(threadId)),
      getThreadRecords: (threadId) => Effect.succeed(idleThreadProjection(shellOf(threadId))),
    }),
  ),
  Layer.provide(
    Layer.mock(WebPush)({
      status: Effect.succeed({ enabled: true, publicKey: "Btest" }),
      setEnabled: (enabled) =>
        Effect.sync(() => {
          toggles.push(enabled);
          return { enabled, publicKey: enabled ? "Btest" : null };
        }),
    }),
  ),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "web-push-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "web-push-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const callAsThread = (caller: string, args: Record<string, unknown>) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "web_push", arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment-web-push-test"),
      requestNamespace: "provider-session-web-push-test",
      thread: {
        threadId: ThreadId.make(caller),
        providerSessionId: "provider-session-web-push-test",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
      issuedAt: 1,
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

const callAsOutsideClient = (
  input: {
    readonly access: "read-only" | "approval-required" | "auto" | "full-access";
    readonly linked?: boolean;
  },
  args: Record<string, unknown>,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "web_push", arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment-web-push-test"),
      requestNamespace: "outside-client-web-push-test",
      thread: undefined,
      client: {
        sessionId: "client-1",
        label: "Test Client",
        access: input.access,
        ...(input.linked === true ? { linked: true } : {}),
      },
      capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
      issuedAt: 1,
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

it.layer(layer)((it) => {
  it.effect.each([
    "thread:approval-required",
    "thread:auto-accept-edits",
    "thread:auto",
    "thread:plan",
  ] as const)("refuses %s from changing global Web Push setting", (caller) =>
    Effect.gen(function* () {
      toggles.length = 0;
      const result = yield* callAsThread(caller, { enabled: false });
      expect(result.isError).toBe(true);
      expect(toggles).toEqual([]);
    }),
  );

  it.effect("refuses narrow and linked outside MCP clients from toggling Web Push", () =>
    Effect.gen(function* () {
      toggles.length = 0;
      expect((yield* callAsOutsideClient({ access: "auto" }, { enabled: false })).isError).toBe(
        true,
      );
      expect(
        (yield* callAsOutsideClient({ access: "approval-required" }, { enabled: false })).isError,
      ).toBe(true);
      expect(
        (yield* callAsOutsideClient({ access: "auto", linked: true }, { enabled: false })).isError,
      ).toBe(true);
      expect(toggles).toEqual([]);
    }),
  );

  it.effect("allows full-access callers to toggle Web Push and any caller to read status", () =>
    Effect.gen(function* () {
      toggles.length = 0;
      expect((yield* callAsThread("thread:plan", {})).isError).toBeFalsy();
      expect((yield* callAsOutsideClient({ access: "read-only" }, {})).isError).toBeFalsy();
      expect((yield* callAsThread("thread:full-access", { enabled: false })).isError).toBeFalsy();
      expect(
        (yield* callAsOutsideClient({ access: "full-access" }, { enabled: true })).isError,
      ).toBeFalsy();
      expect(toggles).toEqual([false, true]);
    }),
  );
});
