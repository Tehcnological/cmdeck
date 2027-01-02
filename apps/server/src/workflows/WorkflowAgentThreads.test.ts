import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkflowAgentThreads from "./WorkflowAgentThreads.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import { unavailable, WorkflowForge } from "./WorkflowForge.ts";

const threadId = ThreadId.make("thread-1");
const OVERFLOW = "request (13279 tokens) exceeds the available context size (8192 tokens)";

const layer = WorkflowAgentThreads.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project") } as never),
        waitForThread: () =>
          Effect.succeed({
            threadId,
            run: { id: "run-1", threadId, ordinal: 1, status: "failed" },
            timedOut: false,
          } as never),
        getThreadRecords: () =>
          Effect.succeed({
            messages: [],
            providerTurns: [],
            turnItems: [
              {
                id: "item-1",
                runId: "run-1",
                ordinal: 1,
                type: "error",
                failure: { message: OVERFLOW },
              },
            ],
          } as never),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        prepareRun: () => Effect.void,
      }),
      Layer.mock(ProjectService.ProjectService)({}),
      Layer.mock(ProviderRegistry.ProviderRegistry)({}),
      Layer.mock(ServerSettings.ServerSettingsService)({}),
      Layer.mock(PeerMcpClient.PeerMcpClient)({}),
      Layer.mock(PeerLinks.PeerLinks)({}),
      Layer.succeed(WorkflowForge, unavailable),
      Layer.mock(ThreadIssueService.ThreadIssueService)({}),
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
      }),
      NodeCrypto.layer,
    ),
  ),
);

it.effect("a workflow agent's failed turn says the provider's error, not only that it failed", () =>
  Effect.gen(function* () {
    const agents = yield* WorkflowAgents;
    const result = yield* agents.result({ threadId, turnId: "run-1" });
    assert.equal(result.ending, "failed");
    assert.include(result.detail, OVERFLOW);
  }).pipe(Effect.provide(layer)),
);
