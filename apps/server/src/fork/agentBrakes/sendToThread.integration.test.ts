import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../../peer/RemoteDelegation.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";
import * as AgentBrakes from "./AgentBrakes.ts";

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:brakes"),
  requestNamespace: "client:brakes",
  thread: undefined,
  client: { sessionId: "brakes", label: "Claude Code", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  linkedEnvironments: false,
};

const idle = liveThreadShell(ThreadId.make("thread:idle"), { activeRunId: null });
const incognito = liveThreadShell(ThreadId.make("thread:incognito"), { activeRunId: null });

const layer = (shells: ReadonlyArray<OrchestrationV2ThreadShell>, sends: Array<ThreadId>) => {
  const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
    getProjectThreadRecords: (input) =>
      Effect.succeed(idleThreadProjection(shells.find((shell) => shell.id === input.threadId)!)),
    sendToThread: (input) => {
      sends.push(input.threadId);
      return Effect.succeed({
        run: { id: RunId.make(`run:${sends.length}`), status: "running" },
        delivery: "started",
      } as never);
    },
  });
  const dependencies = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    threads,
    ServerSettings.layerTest({ cmdeck: { agentBrakes: { wakeCooldownSeconds: 300 } } }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
      list: () => Effect.succeed([]),
    }),
    Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
    Layer.mock(SecretRequests.SecretRequests)({}),
    Layer.mock(RemoteDelegation.RemoteDelegation)({}),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
    Layer.mock(GitVcsDriver.GitVcsDriver)({}),
    Layer.mock(MemoryStore.MemoryStore)({
      threadMode: (threadId) =>
        Effect.succeed(threadId === incognito.id ? "incognito" : "persistent"),
    }),
  );
  return OrchestratorMcpService.layer.pipe(
    Layer.provide(AgentBrakes.layer),
    Layer.provideMerge(dependencies),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
};

describe("t3_thread_send through the agent brakes", () => {
  it.effect("refuses a second wake inside the cooldown and hides an incognito thread", () =>
    Effect.gen(function* () {
      const sends: Array<ThreadId> = [];
      yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        yield* mcp.sendToThread(client, { threadId: idle.id, message: "first" });
        const cooled = yield* mcp
          .sendToThread(client, { threadId: idle.id, message: "second" })
          .pipe(Effect.flip);
        assert.equal(cooled.code, "capability_denied");
        assert.include(cooled.message, "Try again in 300s");

        const hidden = yield* mcp
          .sendToThread(client, { threadId: incognito.id, message: "hello" })
          .pipe(Effect.flip);
        assert.equal(hidden.code, "thread_not_found");
        assert.equal(hidden.message, `Thread ${incognito.id} was not found.`);
      }).pipe(Effect.provide(layer([idle, incognito], sends)));
      assert.deepStrictEqual(sends, [idle.id]);
    }),
  );
});
