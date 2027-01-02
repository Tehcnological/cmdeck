import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type CommandId,
  EnvironmentId,
  NodeId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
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
import * as AgentDiscipline from "../agentDiscipline/AgentDiscipline.ts";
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
const parent = liveThreadShell(ThreadId.make("thread:parent"), {
  runtimeMode: "approval-required",
});

const parentScope: McpInvocationScope = {
  ...client,
  thread: {
    threadId: parent.id,
    providerSessionId: "session:parent",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
};

const layer = (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  sends: Array<ThreadId>,
  options: {
    readonly budgetRefusal?: string;
    readonly delegated?: Array<string | undefined>;
    readonly receipts?: Set<CommandId>;
    readonly subagents?: ReadonlyArray<unknown>;
  } = {},
) => {
  const receipts = options.receipts ?? new Set<CommandId>();
  const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
    getProjectThreadRecords: (input) =>
      Effect.succeed(idleThreadProjection(shells.find((shell) => shell.id === input.threadId)!)),
    getThreadRecords: (threadId) =>
      Effect.succeed({
        ...idleThreadProjection(shells.find((shell) => shell.id === threadId)!),
        subagents: options.subagents ?? [],
        runs: [
          {
            id: RunId.make("run:parent"),
            status: "running",
            rootNodeId: NodeId.make("node:parent"),
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        ],
      } as never),
    hasReceipt: (commandId) => Effect.succeed(receipts.has(commandId)),
    sendToThread: (input) => {
      sends.push(input.threadId);
      receipts.add(input.commandId);
      return Effect.succeed({
        dispatch: { storedEvents: [] },
        run: { id: RunId.make(`run:${sends.length}`), status: "running" },
        delivery: "started",
      } as never);
    },
  });
  const dependencies = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    ServerConfig.layerTest(process.cwd(), { prefix: "cmdeck-agent-brakes-" }).pipe(
      Layer.provide(NodeServices.layer),
      Layer.orDie,
    ),
    threads,
    ServerSettings.layerTest({ cmdeck: { agentBrakes: { wakeCooldownSeconds: 300 } } }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed([]),
      refreshInstance: () => Effect.succeed([]),
    }),
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
      list: () => Effect.succeed([]),
    }),
    Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
    Layer.mock(SecretRequests.SecretRequests)({}),
    Layer.mock(RemoteDelegation.RemoteDelegation)({
      // Stops before the task is read back: reaching here means the delegation was let through.
      delegate: (_scope, input) => {
        options.delegated?.push(input.clientRequestId);
        return Effect.fail(
          new OrchestratorMcpFailure({ code: "orchestration_error", message: "delegated" }),
        );
      },
    }),
    Layer.mock(AgentDiscipline.AgentDiscipline)({
      delegationRefusal: () => Effect.succeed(options.budgetRefusal),
      acquireDelegationSlot: () =>
        Effect.succeed(
          options.budgetRefusal === undefined
            ? { admitted: true as const, release: Effect.void }
            : { admitted: false as const, refusal: options.budgetRefusal },
        ),
      noteSubagentSettled: () => {},
      claudeHooks: () => ({}),
    }),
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

  it.effect("replays an accepted send instead of holding it to the cooldown", () =>
    Effect.gen(function* () {
      const sends: Array<ThreadId> = [];
      yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const request = { threadId: idle.id, message: "first", clientRequestId: "send-1" };
        yield* mcp.sendToThread(client, request);
        yield* mcp.sendToThread(client, request);
      }).pipe(Effect.provide(layer([idle], sends)));
      assert.deepStrictEqual(sends, [idle.id, idle.id]);
    }),
  );
});

describe("delegate_task through the budgets", () => {
  const remote = { environmentId: EnvironmentId.make("environment:there") };

  it.effect("holds a remote delegation to the parent's subagent budget, except a retry", () =>
    Effect.gen(function* () {
      const delegated: Array<string | undefined> = [];
      const receipts = new Set<CommandId>([
        RemoteDelegation.remoteDelegateCommandId(client.requestNamespace, "accepted"),
      ]);
      yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const refused = yield* mcp
          .delegateTask(parentScope, { task: "look", target: remote, clientRequestId: "new" })
          .pipe(Effect.flip);
        assert.equal(refused.code, "capability_denied");
        assert.equal(refused.message, "cap reached");
        const retried = yield* mcp
          .delegateTask(parentScope, { task: "look", target: remote, clientRequestId: "accepted" })
          .pipe(Effect.flip);
        assert.equal(retried.message, "delegated");
      }).pipe(
        Effect.provide(layer([parent], [], { budgetRefusal: "cap reached", delegated, receipts })),
      );
      assert.deepStrictEqual(delegated, ["accepted"]);
    }),
  );

  it.effect("charges no spawn for a delegation its own checks reject", () =>
    Effect.gen(function* () {
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      const rejected = yield* mcp
        .delegateTask(parentScope, { task: "look", runtimeMode: "full-access" })
        .pipe(Effect.flip);
      assert.notEqual(rejected.code, "capability_denied");
      const sql = yield* SqlClient.SqlClient;
      const charged = yield* sql<{ readonly count: number }>`
        SELECT count FROM agent_brake_spawns`;
      assert.deepStrictEqual(charged, []);
    }).pipe(Effect.provide(layer([parent], []))),
  );

  it.effect(
    "refuses a duplicate active remote delegation unless replaying the same clientRequestId",
    () =>
      Effect.gen(function* () {
        const delegated: Array<string | undefined> = [];
        const receipts = new Set<CommandId>([
          RemoteDelegation.remoteDelegateCommandId(client.requestNamespace, "accepted"),
        ]);
        const activeRemote = {
          id: NodeId.make("task:remote-1"),
          threadId: parent.id,
          runId: RunId.make("run:parent"),
          parentNodeId: NodeId.make("node:parent"),
          origin: "app_owned",
          createdBy: "agent",
          driver: "codex",
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerThreadId: null,
          childThreadId: null,
          remoteChild: {
            environmentId: remote.environmentId,
            projectId: "project:there",
            threadId: "thread:there",
            title: "remote",
          },
          nativeTaskRef: null,
          prompt: "corroborate security posture",
          title: null,
          model: null,
          status: "running",
          result: null,
          startedAt: null,
          completedAt: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
        yield* Effect.gen(function* () {
          const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
          const dup = yield* mcp
            .delegateTask(parentScope, {
              task: "corroborate   security posture",
              target: remote,
              clientRequestId: "fresh-dup",
            })
            .pipe(Effect.flip);
          assert.equal(dup.code, "capability_denied");
          assert.include(dup.message, "task:remote-1");

          const replay = yield* mcp
            .delegateTask(parentScope, {
              task: "corroborate security posture",
              target: remote,
              clientRequestId: "accepted",
            })
            .pipe(Effect.flip);
          assert.equal(replay.message, "delegated");
        }).pipe(
          Effect.provide(layer([parent], [], { delegated, receipts, subagents: [activeRemote] })),
        );
        assert.deepStrictEqual(delegated, ["accepted"]);
      }),
  );
});
