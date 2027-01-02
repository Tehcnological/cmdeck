// oxlint-disable t3code/no-mock-soup-in-tests -- Isolated unit test of messaging_bind dual-thread authorization.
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
import { MessagingService } from "./MessagingService.ts";
import { toolkit as MessagingToolkit, layer as messagingToolLayer } from "./mcpTools.ts";

const fullAccessThread = ThreadId.make("thread:full-access");
const approvalThread = ThreadId.make("thread:approval-required");
const planThread = ThreadId.make("thread:plan");

const shellOf = (threadId: ThreadId) => ({
  ...liveThreadShell(threadId, {
    runtimeMode: threadId === fullAccessThread ? "full-access" : "approval-required",
    interactionMode: threadId === planThread ? "plan" : "default",
  }),
});

const boundCalls: Array<{ channelId: string; chatId: string; threadId: string }> = [];
const unboundCalls: Array<{ channelId: string; chatId: string }> = [];

const layer = McpHttpServer.toolkitRegistration(MessagingToolkit, messagingToolLayer).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shellOf(threadId)),
      getThreadRecords: (threadId) => Effect.succeed(idleThreadProjection(shellOf(threadId))),
    }),
  ),
  Layer.provide(
    Layer.succeed(MessagingService, {
      connect: () => Effect.succeed("ch-1"),
      listChats: Effect.succeed([
        {
          kind: "telegram",
          channelId: "ch-1",
          channelName: "Phone",
          chatId: "chat-full",
          label: "Owner",
          threadId: fullAccessThread,
          threadTitle: "Full thread",
        },
        {
          kind: "telegram",
          channelId: "ch-1",
          channelName: "Phone",
          chatId: "chat-approval",
          label: "Approval chat",
          threadId: approvalThread,
          threadTitle: "Approval thread",
        },
        {
          kind: "telegram",
          channelId: "ch-1",
          channelName: "Phone",
          chatId: "chat-unbound",
          label: "Unbound chat",
          threadId: null,
          threadTitle: null,
        },
      ]),
      bind: (input) =>
        Effect.sync(() => {
          boundCalls.push({ ...input });
        }),
      unbind: (input) =>
        Effect.sync(() => {
          unboundCalls.push({ ...input });
        }),
    }),
  ),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "messaging-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "messaging-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const callAsThread = (caller: ThreadId, args: Record<string, unknown>) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "messaging_bind", arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment-messaging-test"),
      requestNamespace: "provider-session-messaging-test",
      thread: {
        threadId: caller,
        providerSessionId: "provider-session-messaging-test",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
      issuedAt: 1,
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

const callAsOutsideClient = (
  access: "approval-required" | "full-access",
  args: Record<string, unknown>,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "messaging_bind", arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment-messaging-test"),
      requestNamespace: "outside-client-messaging-test",
      thread: undefined,
      client: {
        sessionId: "client-1",
        label: "Test Client",
        access,
      },
      capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
      issuedAt: 1,
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

it.layer(layer)((it) => {
  it.effect(
    "refuses low-privilege callers from unbinding a chat bound to a full-access thread",
    () =>
      Effect.gen(function* () {
        unboundCalls.length = 0;
        const fromApproval = yield* callAsThread(approvalThread, {
          channelId: "ch-1",
          chatId: "chat-full",
          unbind: true,
        });
        expect(fromApproval.isError).toBe(true);

        const fromPlan = yield* callAsThread(planThread, {
          channelId: "ch-1",
          chatId: "chat-full",
          unbind: true,
        });
        expect(fromPlan.isError).toBe(true);

        const fromNarrowClient = yield* callAsOutsideClient("approval-required", {
          channelId: "ch-1",
          chatId: "chat-full",
          unbind: true,
        });
        expect(fromNarrowClient.isError).toBe(true);
        expect(unboundCalls).toEqual([]);
      }),
  );

  it.effect(
    "refuses low-privilege callers from hijacking a chat bound to a full-access thread",
    () =>
      Effect.gen(function* () {
        boundCalls.length = 0;
        const explicitRebind = yield* callAsThread(approvalThread, {
          channelId: "ch-1",
          chatId: "chat-full",
          threadId: approvalThread,
        });
        expect(explicitRebind.isError).toBe(true);

        const implicitRebind = yield* callAsThread(approvalThread, {
          channelId: "ch-1",
          chatId: "chat-full",
        });
        expect(implicitRebind.isError).toBe(true);

        const narrowClientRebind = yield* callAsOutsideClient("approval-required", {
          channelId: "ch-1",
          chatId: "chat-full",
          threadId: approvalThread,
        });
        expect(narrowClientRebind.isError).toBe(true);
        expect(boundCalls).toEqual([]);
      }),
  );

  it.effect(
    "allows authorized callers to bind unbound chats, manage own chats, and full-access to rebind/unbind",
    () =>
      Effect.gen(function* () {
        boundCalls.length = 0;
        unboundCalls.length = 0;

        const bindUnbound = yield* callAsThread(approvalThread, {
          channelId: "ch-1",
          chatId: "chat-unbound",
        });
        expect(bindUnbound.isError).toBeFalsy();

        const unbindOwn = yield* callAsThread(approvalThread, {
          channelId: "ch-1",
          chatId: "chat-approval",
          unbind: true,
        });
        expect(unbindOwn.isError).toBeFalsy();

        const fullAccessUnbind = yield* callAsThread(fullAccessThread, {
          channelId: "ch-1",
          chatId: "chat-full",
          unbind: true,
        });
        expect(fullAccessUnbind.isError).toBeFalsy();

        const fullAccessRebind = yield* callAsOutsideClient("full-access", {
          channelId: "ch-1",
          chatId: "chat-full",
          threadId: approvalThread,
        });
        expect(fullAccessRebind.isError).toBeFalsy();

        expect(boundCalls).toEqual([
          { channelId: "ch-1", chatId: "chat-unbound", threadId: approvalThread },
          { channelId: "ch-1", chatId: "chat-full", threadId: approvalThread },
        ]);
        expect(unboundCalls).toEqual([
          { channelId: "ch-1", chatId: "chat-approval" },
          { channelId: "ch-1", chatId: "chat-full" },
        ]);
      }),
  );
});
