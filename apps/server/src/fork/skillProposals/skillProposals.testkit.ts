import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
} from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as TextGenerators from "../../textGeneration/TextGenerators.ts";
import * as Decisions from "../decisions/Decisions.ts";
import { generators, LOCAL_GENERATOR } from "../decisions/decisions.testkit.ts";
import { message, project } from "../lessons/lessons.testkit.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";
import type { ToolItem } from "./eligibility.ts";
import type { SkillReply } from "./prompt.ts";
import * as SkillProposals from "./SkillProposals.ts";

export { project };

let sequence = 0;
const at = DateTime.makeUnsafe(Date.UTC(2026, 10, 28, 9, 0));

/** A finished shell command the agent ran in `thread-main`. */
export const command = (input: string): ToolItem => {
  sequence += 1;
  return {
    id: TurnItemId.make(`item-${sequence}`),
    threadId: ThreadId.make("thread-main"),
    runId: RunId.make("run-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: sequence,
    status: "completed",
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    type: "command_execution",
    input,
    output: "TOOL-OUTPUT-MARKER",
  } as ToolItem;
};

export const toolCalls = (count: number) =>
  Array.from({ length: count }, (_, index) => command(`pnpm test --filter step-${index}`));

export const thread = {
  id: ThreadId.make("thread-main"),
  projectId: project,
  archivedAt: null,
  historyOrigin: "native",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-main" },
} as unknown as OrchestrationV2AppThread;

const chat = (): ReadonlyArray<OrchestrationV2ConversationMessage> => [
  message("user", "The upload test is flaky again, find out why.", 0),
  message(
    "assistant",
    "I reran it 20 times with --repeat, bisected the timing and found the race.",
    1,
  ),
  message("user", "Good, that rerun-and-bisect approach works every time for flaky tests.", 2),
  message("assistant", "Agreed; it is the same steps for any flaky test.", 3),
];

export const GOOD_SKILL: SkillReply = {
  skill: {
    name: "flaky-test-triage",
    description: "Find the cause of a flaky test by rerunning and bisecting it.",
    body: "## When to use\nA test fails only sometimes.\n\n## Steps\n1. Rerun it 20 times with `--repeat`.\n2. Bisect the timing.\n\n## Gotchas\nSeed random data.",
  },
};

/** A model that answers every skill prompt with `world.reply`, recording each prompt. */
export const makeWorld = (
  options: { readonly memoryEnabled?: boolean; readonly model?: boolean } = {},
) => {
  const state: {
    reply: SkillReply;
    prompts: Array<string>;
    thread: OrchestrationV2AppThread;
    messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
    tools: ReadonlyArray<ToolItem>;
    /** Runs while the model is answering, to change settings or the thread meanwhile. */
    during: Effect.Effect<void>;
    /** Runs after the service moves a folder, to change things between its steps. */
    afterMove: Effect.Effect<void>;
    /** Runs once after the next thread lookup, then resets. */
    afterFind: Effect.Effect<void>;
  } = {
    reply: GOOD_SKILL,
    prompts: [],
    thread,
    messages: chat(),
    tools: toolCalls(6),
    during: Effect.void,
    afterMove: Effect.void,
    afterFind: Effect.void,
  };
  const runner: TextGenerationOperations.Runner = (request) => {
    state.prompts.push(request.prompt);
    return state.during.pipe(
      Effect.andThen(
        TextGenerationOperations.decodeJsonReply(request, "fake", JSON.stringify(state.reply)),
      ),
    );
  };
  const layer = (home: string, hub?: Layer.Layer<MilestoneHub.MilestoneHub>) =>
    Layer.effect(SkillProposals.SkillProposals, SkillProposals.make).pipe(
      Layer.provide(
        Layer.effect(
          FileSystem.FileSystem,
          Effect.map(FileSystem.FileSystem, (fs) =>
            FileSystem.make({
              ...fs,
              rename: (from, to) => fs.rename(from, to).pipe(Effect.tap(() => state.afterMove)),
            }),
          ),
        ),
      ),
      Layer.provideMerge(Decisions.layer),
      Layer.provideMerge(MemoryStore.layer),
      Layer.provideMerge(hub ?? MilestoneHub.layer),
      Layer.provide(
        Layer.mock(TextGenerators.TextGenerators)({
          runner: (id) => Effect.succeed(id === LOCAL_GENERATOR ? runner : undefined),
        }),
      ),
      Layer.provide(
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      ),
      Layer.provide(
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          findThread: (threadId) =>
            Effect.suspend(() => {
              const hook = state.afterFind;
              state.afterFind = Effect.void;
              return hook.pipe(Effect.as(threadId === thread.id ? state.thread : null));
            }),
          getMessageCount: () => Effect.sync(() => state.messages.length),
          getThreadRecords: (() =>
            Effect.sync(() => ({
              thread: state.thread,
              messages: state.messages,
              turnItems: state.tools,
            }))) as unknown as ProjectionStore.ProjectionStoreV2["Service"]["getThreadRecords"],
        }),
      ),
      Layer.provide(
        Layer.mock(ProjectStore.ProjectStoreV2)({
          getShell: (projectId) =>
            Effect.succeedSome({
              id: projectId,
              repositoryIdentity: null,
            } as OrchestrationProjectShell),
        }),
      ),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provideMerge(
        ServerSettings.layerTest({
          textGenerators: generators,
          cmdeck: {
            memoryEnabled: options.memoryEnabled ?? true,
            decisionModel:
              (options.model ?? true) ? { instanceId: LOCAL_GENERATOR, model: "qwen3" } : null,
          },
        }),
      ),
      Layer.provideMerge(ServerConfig.layerTest(home, { prefix: "cmdeck-skill-proposals-" })),
      Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
      Layer.provide(Layer.succeed(HostProcess.Environment, {})),
      Layer.provide(NodeCrypto.layer),
      Layer.provideMerge(NodeServices.layer),
    );
  return { state, layer };
};
