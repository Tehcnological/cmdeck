import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { archiveCommand, makeOnDomainEvent } from "./autoArchive.ts";
import { mergedEvent, recent } from "./autoArchive.testkit.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
// The effect worker is off, so a started run stays in progress and no provider is opened.
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed"),
} as ProviderAdapter.ProviderAdapter["Service"];

it.effect("does not archive a thread whose run started during the Git checks", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread-1");
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make("project"),
      title: "Merged",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "feat",
      worktreePath: "/worktrees/r/feat",
    });
    const notes: string[] = [];
    const onEvent = makeOnDomainEvent({
      enabled: Effect.succeed(true),
      thread: orchestrator.getThreadShell,
      isManagedWorktree: () => Effect.succeed(true),
      // The user sends a message while the worktree's Git state is being read.
      keepReason: () =>
        orchestrator
          .dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("message"),
            threadId,
            messageId: MessageId.make("message"),
            text: "One more change",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          })
          .pipe(Effect.orDie, Effect.as(null)),
      archive: (id) => orchestrator.dispatch(archiveCommand(id, "race")).pipe(Effect.asVoid),
      note: (_thread, _run, message) => Effect.sync(() => void notes.push(message)),
    });

    yield* onEvent(mergedEvent(recent));

    const projection = yield* orchestrator.getThreadProjection(threadId);
    assert.isNull(projection.thread.archivedAt);
    assert.lengthOf(projection.runs, 1);
    assert.notInclude(["cancelled", "interrupted"], projection.runs[0]!.status);
  }).pipe(
    Effect.provide(
      ProviderReplayHarness.layerWithRegistry(
        { name: "auto-archive-race" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
      ),
    ),
  ),
);
