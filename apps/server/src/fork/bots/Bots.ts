import { CommandId, ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type BotCreateInput,
  type BotProfile,
  type BotRestoreResult,
  type BotScheduleInput,
  BotsError,
  type BotUpdateInput,
  type BotWakeResult,
  botNameProblem,
  type MemoryScope,
} from "@t3tools/contracts/fork";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  ProviderInteractionMode,
  RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { hasRunningDelegatedTasks } from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";

/** Who asked: a person in a client, or an agent through MCP. */
export interface BotActor {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

interface BotRow {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly modelSelectionJson: string;
  readonly runtimeMode: string;
  readonly interactionMode: string;
  readonly channelBindingsJson: string;
  readonly status: "active" | "deleted";
  readonly deletedStateJson: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** What deleting a bot paused and retired, so restoring it undoes exactly that. */
const DeletedState = Schema.Struct({
  taskIds: Schema.Array(Schema.String),
  memoryItemIds: Schema.Array(Schema.String),
});
const DeletedStateJson = Schema.fromJsonString(DeletedState);
const ModelSelectionJson = Schema.fromJsonString(ModelSelection);
const decodeDeletedState = Schema.decodeUnknownSync(DeletedStateJson);
const encodeDeletedState = Schema.encodeSync(DeletedStateJson);
const decodeModelSelection = Schema.decodeUnknownSync(ModelSelectionJson);
const encodeModelSelection = Schema.encodeSync(ModelSelectionJson);
const decodeRuntimeMode = Schema.decodeUnknownSync(RuntimeMode);
const decodeInteractionMode = Schema.decodeUnknownSync(ProviderInteractionMode);
const decodeBindings = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const botMemoryScope = (botId: string): MemoryScope => `bot:${botId}`;

const toProfile = (row: BotRow, tasks: ReadonlyArray<ScheduledTask>): BotProfile => ({
  id: row.id,
  name: row.name,
  instructions: row.instructions,
  projectId: ProjectId.make(row.projectId),
  threadId: ThreadId.make(row.threadId),
  modelSelection: decodeModelSelection(row.modelSelectionJson),
  runtimeMode: decodeRuntimeMode(row.runtimeMode),
  interactionMode: decodeInteractionMode(row.interactionMode),
  memoryScope: botMemoryScope(row.id),
  scheduledTaskIds: tasks.filter((task) => task.threadId === row.threadId).map((task) => task.id),
  channelBindings: decodeBindings(row.channelBindingsJson),
  status: row.status,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const fail = (reason: string) => Effect.fail(new BotsError({ reason }));
// MCP callers skip the contract schema, so the service checks names itself.
const checkName = (name: string) => {
  const problem = botNameProblem(name);
  return problem === undefined ? Effect.void : fail(problem);
};
const isBotsError = Schema.is(BotsError);

export class Bots extends Context.Service<
  Bots,
  {
    readonly list: Effect.Effect<ReadonlyArray<BotProfile>, BotsError>;
    /** Creates the bot's pinned thread in the project root, then its profile. */
    readonly create: (
      input: BotCreateInput,
      actor: BotActor,
    ) => Effect.Effect<BotProfile, BotsError>;
    readonly update: (input: BotUpdateInput) => Effect.Effect<BotProfile, BotsError>;
    /** Archives the thread, pauses its tasks and retires its memory. Reversed by `restore`. */
    readonly delete: (id: string) => Effect.Effect<BotProfile, BotsError>;
    readonly restore: (id: string) => Effect.Effect<BotRestoreResult, BotsError>;
    /** Adds a scheduled task that continues the bot's own thread. */
    readonly schedule: (
      input: BotScheduleInput,
      actor: BotActor,
    ) => Effect.Effect<BotProfile, BotsError>;
    /** Runs the bot's first scheduled task now, in its thread. */
    readonly wake: (id: string) => Effect.Effect<BotWakeResult, BotsError>;
    /** Every mode set the bot's work runs at: its profile, its thread, and the tasks bound to it. */
    readonly runModes: (id: string) => Effect.Effect<
      {
        readonly threadId: ThreadId;
        readonly modes: ReadonlyArray<{
          readonly runtimeMode: RuntimeMode;
          readonly interactionMode: ProviderInteractionMode;
        }>;
      },
      BotsError
    >;
    /** Ticks after any bot changes, so every client reads the list again. */
    readonly changes: Effect.Effect<Stream.Stream<number>, never, Scope.Scope>;
  }
>()("t3/fork/bots/Bots") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const memory = yield* MemoryStore.MemoryStore;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Delete, restore, schedule and wake read the bot's state, then change it; one at a time keeps it true.
  const lifecycle = yield* Semaphore.make(1);
  const changed = yield* PubSub.unbounded<void>();
  const changeCount = { value: 0 };
  const tick = Effect.suspend(() => {
    changeCount.value += 1;
    return PubSub.publish(changed, undefined);
  });
  const announce = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.tap(effect, () => tick);
  // A schedule added to or removed from a bot's thread in Scheduled tasks changes its profile too.
  yield* scheduledTasks.subscribeList().pipe(
    Stream.map(({ tasks }) => tasks.map((task) => `${task.id}@${task.threadId}`).join()),
    Stream.changes,
    Stream.drop(1),
    Stream.runForEach(() => tick),
    Effect.catchCause((cause) =>
      Effect.logWarning("Bots stopped following scheduled task changes.", cause),
    ),
    Effect.forkScoped,
  );

  const failsTo =
    (action: string) =>
    <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((error) =>
          isBotsError(error)
            ? error
            : new BotsError({ reason: `Could not ${action}: ${error.message}` }),
        ),
      );

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const uuid = random.uuidV4().pipe(failsTo("name the bot"));

  const selectRows = sql.literal(`SELECT id, name, instructions, project_id AS "projectId",
    thread_id AS "threadId", model_selection_json AS "modelSelectionJson",
    runtime_mode AS "runtimeMode", interaction_mode AS "interactionMode", channel_bindings_json AS "channelBindingsJson", status,
    deleted_state_json AS "deletedStateJson", created_at AS "createdAt", updated_at AS "updatedAt"
    FROM bot_profiles`);

  const tasks = scheduledTasks.list().pipe(
    Effect.map((result) => result.tasks),
    failsTo("read the scheduled tasks"),
  );

  const requireRow = (id: string) =>
    sql<BotRow>`${selectRows} WHERE id = ${id}`.pipe(
      failsTo("read the bot"),
      Effect.flatMap((rows) =>
        rows[0] === undefined ? fail(`No bot ${id}.`) : Effect.succeed(rows[0]),
      ),
    );

  const profileOf = (id: string) =>
    Effect.all([requireRow(id), tasks]).pipe(Effect.map(([row, all]) => toProfile(row, all)));

  const commandId = (purpose: string) =>
    uuid.pipe(Effect.map((id) => CommandId.make(`bot:${purpose}:${id}`)));

  const dispatch = (command: OrchestrationV2ServerCommand, action: string) =>
    threads.dispatch(command).pipe(failsTo(action), Effect.asVoid);

  const defaultModel = Effect.fn("Bots.defaultModel")(function* (projectId: ProjectId) {
    const project = yield* projects.getShell(projectId).pipe(failsTo("read the project"));
    if (Option.isNone(project)) return yield* fail(`No project ${projectId}.`);
    const current = yield* settings.getSettings.pipe(failsTo("read the settings"));
    const selection = resolveProjectSettings(current, projectId, project.value).settings
      .defaultModelSelection;
    if (selection === null) {
      return yield* fail("This project has no default model. Choose a model for the bot.");
    }
    return selection;
  });

  const create: Bots["Service"]["create"] = Effect.fn("Bots.create")(function* (input, actor) {
    yield* checkName(input.name);
    const modelSelection = input.modelSelection ?? (yield* defaultModel(input.projectId));
    const runtimeMode =
      input.runtimeMode ??
      clampManagedRuntimeMode(settings.managedPolicy, DEFAULT_RUNTIME_MODE) ??
      DEFAULT_RUNTIME_MODE;
    const interactionMode = input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE;
    const id = yield* uuid;
    const threadId = ThreadId.make(yield* uuid);
    yield* dispatch(
      {
        type: "thread.create",
        commandId: yield* commandId("create"),
        threadId,
        projectId: input.projectId,
        title: input.name,
        modelSelection,
        runtimeMode,
        interactionMode,
        branch: null,
        worktreePath: null,
        createdBy: actor.createdBy,
        creationSource: actor.creationSource,
      },
      "create the bot's thread",
    );
    yield* dispatch(
      { type: "thread.pin", commandId: yield* commandId("pin"), threadId },
      "pin the bot's thread",
    );
    const at = yield* now;
    yield* sql`INSERT INTO bot_profiles (id, name, instructions, project_id, thread_id,
        model_selection_json, runtime_mode, interaction_mode, status, created_at, updated_at)
      VALUES (${id}, ${input.name}, ${input.instructions.trim()}, ${input.projectId}, ${threadId},
        ${encodeModelSelection(modelSelection)}, ${runtimeMode}, ${interactionMode}, 'active',
        ${at}, ${at})`.pipe(failsTo("save the bot"));
    return yield* profileOf(id);
  }, announce);

  const requireActive = (id: string) =>
    requireRow(id).pipe(
      Effect.filterOrElse(
        (row) => row.status === "active",
        () => fail("This bot is deleted. Restore it first."),
      ),
    );

  const update: Bots["Service"]["update"] = Effect.fn("Bots.update")(function* (input) {
    const row = yield* requireActive(input.id);
    const name = input.name ?? row.name;
    yield* checkName(name);
    const instructions = input.instructions?.trim() ?? row.instructions;
    if (name !== row.name) {
      yield* dispatch(
        {
          type: "thread.metadata.update",
          commandId: yield* commandId("rename"),
          threadId: ThreadId.make(row.threadId),
          title: name,
        },
        "rename the bot's thread",
      );
    }
    yield* sql`UPDATE bot_profiles SET name = ${name}, instructions = ${instructions},
      updated_at = ${yield* now} WHERE id = ${row.id}`.pipe(failsTo("save the bot"));
    return yield* profileOf(row.id);
  }, announce);

  // The thread may already be archived, unarchived or gone by hand; any other refusal fails.
  const setArchived = Effect.fn("Bots.setArchived")(function* (
    threadId: ThreadId,
    archived: boolean,
  ) {
    const shell = yield* threads.getThreadShell(threadId).pipe(failsTo("read the bot's thread"));
    if (shell === null || (shell.archivedAt !== null) === archived) return;
    if (archived) {
      // The orchestrator refuses this archive too, but only with a generic dispatch error.
      const records = yield* threads
        .getThreadRecords(threadId, ["subagents"])
        .pipe(failsTo("read the bot's thread"));
      if (hasRunningDelegatedTasks(records.subagents)) {
        return yield* fail(
          "This bot can't be deleted while delegated work runs in its thread. Stop that work first, or wait for it to finish.",
        );
      }
    }
    yield* dispatch(
      {
        type: archived ? "thread.archive" : "thread.unarchive",
        commandId: yield* commandId(archived ? "archive" : "unarchive"),
        threadId,
      },
      archived ? "archive the bot's thread" : "unarchive the bot's thread",
    );
  });

  const remove: Bots["Service"]["delete"] = Effect.fn("Bots.delete")(
    function* (id) {
      const row = yield* requireRow(id);
      if (row.status === "deleted") return yield* profileOf(id);
      // First, so a thread with running delegated work stops the delete before anything changes.
      yield* setArchived(ThreadId.make(row.threadId), true);
      const running = (yield* tasks).filter(
        (task) => task.threadId === row.threadId && task.enabled,
      );
      for (const task of running) {
        yield* scheduledTasks
          .setEnabled({ id: task.id, enabled: false })
          .pipe(failsTo("pause the bot's schedule"));
      }
      const memoryItemIds = yield* memory
        .retireScope(botMemoryScope(id))
        .pipe(failsTo("retire the bot's memory"));
      const state = encodeDeletedState({ taskIds: running.map((task) => task.id), memoryItemIds });
      yield* sql`UPDATE bot_profiles SET status = 'deleted', deleted_state_json = ${state},
      updated_at = ${yield* now} WHERE id = ${id}`.pipe(failsTo("delete the bot"));
      return yield* profileOf(id);
    },
    lifecycle.withPermits(1),
    announce,
  );

  const restore: Bots["Service"]["restore"] = Effect.fn("Bots.restore")(
    function* (id) {
      const row = yield* requireRow(id);
      if (row.status === "active") {
        return { ...(yield* profileOf(id)), unresumedScheduledTaskIds: [] };
      }
      const state =
        row.deletedStateJson === null
          ? { taskIds: [], memoryItemIds: [] }
          : decodeDeletedState(row.deletedStateJson);
      yield* setArchived(ThreadId.make(row.threadId), false);
      yield* memory.restoreRetired(state.memoryItemIds).pipe(failsTo("restore the bot's memory"));
      const existing = new Set((yield* tasks).map((task) => task.id));
      const unresumedScheduledTaskIds: Array<ScheduledTaskId> = [];
      for (const taskId of state.taskIds.map((raw) => ScheduledTaskId.make(raw))) {
        if (!existing.has(taskId)) continue;
        // A passed one-time run or a webhook the policy now blocks stays paused; the bot still returns.
        yield* scheduledTasks.setEnabled({ id: taskId, enabled: true }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("A bot's schedule could not resume; left paused.", {
              botId: id,
              taskId,
              reason: error.message,
            }).pipe(Effect.andThen(Effect.sync(() => unresumedScheduledTaskIds.push(taskId)))),
          ),
        );
      }
      yield* sql`UPDATE bot_profiles SET status = 'active', deleted_state_json = NULL,
      updated_at = ${yield* now} WHERE id = ${id}`.pipe(failsTo("restore the bot"));
      return { ...(yield* profileOf(id)), unresumedScheduledTaskIds };
    },
    lifecycle.withPermits(1),
    announce,
  );

  const schedule: Bots["Service"]["schedule"] = Effect.fn("Bots.schedule")(
    function* (input, actor) {
      const row = yield* requireActive(input.id);
      yield* scheduledTasks
        .upsert({
          title: row.name,
          prompt: input.prompt,
          enabled: true,
          schedule: input.schedule,
          projectId: ProjectId.make(row.projectId),
          threadId: ThreadId.make(row.threadId),
          threadMode: "continue",
          workspaceStrategy: { type: "root" },
          modelSelection: decodeModelSelection(row.modelSelectionJson),
          runtimeMode: decodeRuntimeMode(row.runtimeMode),
          interactionMode: decodeInteractionMode(row.interactionMode),
          createdBy: actor.createdBy,
          creationSource: actor.creationSource,
        })
        .pipe(failsTo("schedule the bot"));
      return yield* profileOf(row.id);
    },
    lifecycle.withPermits(1),
    announce,
  );

  const wake: Bots["Service"]["wake"] = Effect.fn("Bots.wake")(function* (id) {
    const row = yield* requireActive(id);
    const task = (yield* tasks).find((candidate) => candidate.threadId === row.threadId);
    if (task === undefined) {
      return yield* fail("This bot has no schedule yet. Add one, then wake it.");
    }
    const result = yield* scheduledTasks.runNow({ id: task.id }).pipe(failsTo("wake the bot"));
    if (result.threadId === null) return yield* fail("The bot's scheduled task did not start.");
    return { threadId: result.threadId };
  }, lifecycle.withPermits(1));

  const runModes: Bots["Service"]["runModes"] = Effect.fn("Bots.runModes")(function* (id) {
    const row = yield* requireRow(id);
    const threadId = ThreadId.make(row.threadId);
    const shell = yield* threads.getThreadShell(threadId).pipe(failsTo("read the bot's thread"));
    const bound = (yield* tasks).filter((task) => task.threadId === row.threadId);
    return {
      threadId,
      modes: [
        {
          runtimeMode: decodeRuntimeMode(row.runtimeMode),
          interactionMode: decodeInteractionMode(row.interactionMode),
        },
        ...(shell === null ? [] : [shell]),
        ...bound,
      ].map(({ runtimeMode, interactionMode }) => ({ runtimeMode, interactionMode })),
    };
  });

  return Bots.of({
    list: Effect.all([
      sql<BotRow>`${selectRows} ORDER BY created_at ASC`.pipe(failsTo("list the bots")),
      tasks,
    ]).pipe(
      Effect.map(([rows, all]) => rows.map((row) => toProfile(row, all))),
      Effect.withSpan("Bots.list"),
    ),
    create,
    update,
    delete: remove,
    restore,
    schedule,
    wake,
    runModes,
    changes: PubSub.subscribe(changed).pipe(
      Effect.map((subscription) =>
        Stream.fromSubscription(subscription).pipe(Stream.map(() => changeCount.value)),
      ),
    ),
  });
});

export const layer = Layer.effect(Bots, make);
