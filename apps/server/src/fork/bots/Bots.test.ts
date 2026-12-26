// Memory ownership cases adapted from kirodotdev/KiroCrew@b75544f0dbef43b7340800819b36ae6cf9fbc2bd
// test/test_member_memory_ownership.py (Apache-2.0), rewritten for bot:<id> memory scopes.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, RunId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile } from "@t3tools/contracts/fork";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  type ScheduledTask,
  ScheduledTaskError,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { OrchestratorDispatchError } from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { nextScheduledRunAt } from "../../scheduledTasks/Schedule.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";
import { asAgentIn, layerMemoryTest, threads } from "../memory/memory.testkit.ts";
import * as TurnContext from "../memory/TurnContext.ts";
import * as ForkMcpToolkits from "../mcpToolkits.ts";
import { layerOrchestratorMcpStubs } from "../checkScripts/checkScripts.testkit.ts";
import { Bots, layer as botsLayer } from "./Bots.ts";

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-test" };
const projectId = ProjectId.make("project-app");
const asPerson = { createdBy: "user", creationSource: "web" } as const;

interface Modes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}
const FULL: Modes = { runtimeMode: "full-access", interactionMode: "default" };

/** Bots over the memory test world, with the thread commands and scheduled tasks it made. */
const makeWorld = Effect.fnUntraced(function* (
  managedPolicy?: Parameters<typeof ServerSettings.layerTest>[1],
) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);
  const tasks = yield* Ref.make<ReadonlyArray<ScheduledTask>>([]);
  const ranNow = yield* Ref.make<ReadonlyArray<ScheduledTaskId>>([]);
  // Each thread's modes; an MCP caller's limits are its own thread's modes.
  const threadModes = yield* Ref.make<ReadonlyMap<string, Modes>>(new Map());
  const archived = yield* Ref.make<ReadonlySet<string>>(new Set());
  // Threads the orchestrator refuses to archive, as it does while delegated work runs.
  const busy = yield* Ref.make<ReadonlySet<string>>(new Set());
  // Tasks the scheduler refuses to turn back on, as it does for a webhook the policy now blocks.
  const refused = yield* Ref.make<ReadonlySet<string>>(new Set());
  // What Scheduled tasks' own clients hear: any change to the task list.
  const taskListChanged = yield* PubSub.unbounded<void>();

  const taskFrom = (input: ScheduledTaskUpsertInput, index: number): ScheduledTask => ({
    id: ScheduledTaskId.make(`task-${index}`),
    title: input.title,
    prompt: input.prompt,
    enabled: input.enabled,
    schedule: { type: "interval", everyMs: 3_600_000 },
    projectId: input.projectId,
    threadId: input.threadId ?? null,
    threadMode: input.threadMode ?? "new_thread",
    sendMode: input.sendMode ?? "queue",
    workspaceStrategy: input.workspaceStrategy,
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    createdBy: input.createdBy ?? "user",
    creationSource: input.creationSource ?? "web",
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  });

  const requireTask = (id: ScheduledTaskId) =>
    Ref.get(tasks).pipe(
      Effect.flatMap((all) => {
        const task = all.find((candidate) => candidate.id === id);
        return task === undefined
          ? Effect.fail(new ScheduledTaskError({ message: "missing" }))
          : Effect.succeed(task);
      }),
    );

  const threadManagement = Layer.mock(ThreadManagementService.ThreadManagementService)({
    dispatch: (command) =>
      Effect.gen(function* () {
        if (command.type === "thread.archive" && (yield* Ref.get(busy)).has(command.threadId)) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Thread has running delegated tasks.",
          });
        }
        // Lets a concurrent caller run between the check and the change, as the real one can.
        yield* Effect.yieldNow;
        yield* Ref.update(commands, (all) => [...all, command]);
        if (command.type === "thread.create") {
          yield* Ref.update(threadModes, (all) =>
            new Map(all).set(command.threadId, {
              runtimeMode: command.runtimeMode,
              interactionMode: command.interactionMode,
            }),
          );
        }
        if (command.type === "thread.archive" || command.type === "thread.unarchive") {
          const archive = command.type === "thread.archive";
          yield* Ref.update(archived, (all) => {
            const next = new Set(all);
            if (archive) next.add(command.threadId);
            else next.delete(command.threadId);
            return next;
          });
        }
        return { sequence: 1, storedEvents: [] };
      }),
    // Shaped as the orchestrator stores a running delegate_task, so Bots reads it as busy.
    getThreadRecords: (threadId) =>
      Ref.get(busy).pipe(
        Effect.map((ids) => ({
          subagents: ids.has(threadId)
            ? [{ origin: "app_owned", childThreadId: "child", status: "running" }]
            : [],
        })),
      ) as never,
    getThreadShell: (threadId) =>
      Effect.all([Ref.get(threadModes), Ref.get(archived)]).pipe(
        Effect.map(([modes, archivedIds]) => ({
          ...liveThreadShell(threadId, modes.get(threadId) ?? FULL),
          archivedAt: archivedIds.has(threadId) ? DateTime.makeUnsafe(0) : null,
        })),
      ),
  });

  const layer = botsLayer.pipe(
    Layer.provideMerge(layerMemoryTest({ memoryEnabled: true, managedPolicy })),
    Layer.provideMerge(threadManagement),
    Layer.provide(
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({
        list: () => Ref.get(tasks).pipe(Effect.map((all) => ({ tasks: all }))),
        subscribeList: () =>
          Stream.unwrap(
            PubSub.subscribe(taskListChanged).pipe(
              Effect.map((subscription) =>
                Stream.concat(Stream.make(undefined), Stream.fromSubscription(subscription)).pipe(
                  Stream.mapEffect(() =>
                    Ref.get(tasks).pipe(Effect.map((all) => ({ tasks: all }))),
                  ),
                ),
              ),
            ),
          ),
        upsert: (input) =>
          Ref.modify(tasks, (all) => {
            const task = taskFrom(input, all.length + 1);
            return [{ task }, [...all, task]];
          }),
        setEnabled: (input) =>
          requireTask(input.id).pipe(
            Effect.tap((task) =>
              Ref.get(refused).pipe(
                Effect.filterOrFail(
                  (ids) => !(input.enabled && ids.has(task.id)),
                  () => new ScheduledTaskError({ message: "Blocked by the managed policy." }),
                ),
              ),
            ),
            // As the real service does, refuse to turn on a one-time task whose time passed.
            Effect.tap((task) =>
              input.enabled && task.schedule.type === "once"
                ? DateTime.now.pipe(
                    Effect.filterOrFail(
                      (now) => nextScheduledRunAt(task.schedule, now) !== null,
                      () => new ScheduledTaskError({ message: "The run time has passed." }),
                    ),
                  )
                : Effect.void,
            ),
            Effect.map((task) => ({ ...task, enabled: input.enabled })),
            Effect.tap((task) =>
              Ref.update(tasks, (all) => all.map((other) => (other.id === task.id ? task : other))),
            ),
            Effect.map((task) => ({ task })),
          ),
        runNow: (input) =>
          requireTask(input.id).pipe(
            Effect.tap(() => Ref.update(ranNow, (all) => [...all, input.id])),
            Effect.map((task) => ({ task, threadId: task.threadId })),
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        getShell: (id) =>
          Effect.succeedSome({
            id,
            title: "App",
            workspaceRoot: "/home/user/app",
            repositoryIdentity: null,
            defaultModelSelection: id === "project-bare" ? null : modelSelection,
            scripts: [],
            createdAt: "2026-11-27T00:00:00.000Z",
            updatedAt: "2026-11-27T00:00:00.000Z",
          }),
      }),
    ),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(ServerSettings.layerTest()),
  );
  const mcpLayer = ForkMcpToolkits.layer(McpHttpServer.toolkitRegistration).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(layer),
    // The check-script toolkit in the same registry needs upstream's orchestrator services.
    Layer.provide(layerOrchestratorMcpStubs()),
  );
  return {
    commands,
    tasks,
    ranNow,
    threadModes,
    busy,
    refused,
    taskListChanged,
    layer,
    mcpLayer,
  };
});

type World = Omit<Effect.Success<ReturnType<typeof makeWorld>>, "layer" | "mcpLayer">;

/** Runs a test against a fresh world, with that world's records in reach. */
const inWorld = <A, E>(
  test: (
    world: World,
  ) => Effect.Effect<A, E, Bots | MemoryStore.MemoryStore | TurnContext.TurnContext>,
  managedPolicy?: Parameters<typeof ServerSettings.layerTest>[1],
) =>
  Effect.gen(function* () {
    const { layer, mcpLayer: _, ...world } = yield* makeWorld(managedPolicy);
    return yield* test(world).pipe(Effect.provide(layer));
  });

/** The same, with the fork MCP tools served in process. */
const inMcpWorld = <A, E>(
  test: (world: World) => Effect.Effect<A, E, Bots | McpServer.McpServer>,
) =>
  Effect.gen(function* () {
    const { layer: _, mcpLayer, ...world } = yield* makeWorld();
    return yield* test(world).pipe(Effect.provide(mcpLayer));
  });

/** Calls a bot tool as an agent in `threads.main`, whose modes are the caller's limits. */
const callTool = (name: string, args: Record<string, unknown>) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    asAgentIn(threads.main.id),
  );

const setCallerModes = (threadModes: Ref.Ref<ReadonlyMap<string, Modes>>, modes: Modes) =>
  Ref.update(threadModes, (all) => new Map(all).set(threads.main.id, modes));

const createBot = (name = "Release Watcher", instructions = "Check for new releases.") =>
  Effect.gen(function* () {
    const bots = yield* Bots;
    return yield* bots.create({ name, instructions, projectId, modelSelection }, asPerson);
  });

const botThread = (bot: BotProfile) => ({ id: bot.threadId, projectId: bot.projectId });

describe("Bots", () => {
  it.effect("creating a bot makes one pinned thread and a bot memory scope", () =>
    inWorld(({ commands }) =>
      Effect.gen(function* () {
        const bot = yield* createBot();
        const sent = yield* Ref.get(commands);
        expect(sent.map((command) => command.type)).toEqual(["thread.create", "thread.pin"]);
        const [create, pin] = sent;
        expect(create).toMatchObject({
          threadId: bot.threadId,
          projectId,
          title: "Release Watcher",
          worktreePath: null,
          createdBy: "user",
        });
        expect(pin).toMatchObject({ threadId: bot.threadId });
        expect(bot).toMatchObject({
          name: "Release Watcher",
          status: "active",
          memoryScope: `bot:${bot.id}`,
          scheduledTaskIds: [],
        });
        expect(yield* (yield* Bots).list).toEqual([bot]);
      }),
    ),
  );

  it.effect("a project with no default model asks for one", () =>
    inWorld(() =>
      Effect.gen(function* () {
        const error = yield* (yield* Bots)
          .create(
            { name: "Bot", instructions: "", projectId: ProjectId.make("project-bare") },
            asPerson,
          )
          .pipe(Effect.flip);
        expect(error.message).toContain("no default model");
      }),
    ),
  );

  it.effect("a bot's memory is visible in its own thread and nowhere else", () =>
    inWorld(() =>
      Effect.gen(function* () {
        const bot = yield* createBot();
        const store = yield* MemoryStore.MemoryStore;
        const own = yield* store.threadContext(botThread(bot));
        expect(own.botId).toBe(bot.id);
        yield* store.remember({
          context: own,
          scope: bot.memoryScope,
          kind: "fact",
          content: "The last release checked was v4.2.0",
          actor: "user",
        });

        const found = yield* store.search({ context: own, query: "release", limit: 5 });
        expect(found.map((item) => item.content)).toEqual(["The last release checked was v4.2.0"]);

        // Same project, different thread: the bot's private memory does not exist for it.
        const other = yield* store.threadContext(threads.main);
        expect(yield* store.search({ context: other, query: "release", limit: 5 })).toEqual([]);
        const refused = yield* store
          .remember({
            context: other,
            scope: bot.memoryScope,
            kind: "fact",
            content: "Planted from elsewhere",
            actor: "user",
          })
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(MemoryStore.MemoryAccessDeniedError);
      }),
    ),
  );

  it.effect(
    "instructions reach every turn in the bot's thread, ahead of memory, and no other",
    () =>
      inWorld(() =>
        Effect.gen(function* () {
          const bot = yield* createBot("Triage", "Label new issues.\n\nNever close an issue.");
          const store = yield* MemoryStore.MemoryStore;
          yield* store.remember({
            context: yield* store.threadContext(threads.main),
            scope: "project:project-app",
            kind: "rule",
            content: "Use pnpm, not npm",
            actor: "user",
          });
          const turnContext = yield* TurnContext.TurnContext;
          const turn = (thread: {
            readonly id: BotProfile["threadId"];
            readonly projectId: ProjectId;
          }) =>
            turnContext
              .contribute({
                thread,
                runId: RunId.make(`run-${thread.id}`),
                message: { text: "Anything new?", createdBy: "system" },
                inject: true,
              })
              .pipe(Effect.map(({ text }) => text));

          const block = yield* turn(botThread(bot));
          expect(block).toContain('## Bot "Triage"');
          expect(block).toContain("- Label new issues.\n- Never close an issue.");
          expect(block.indexOf("Never close an issue.")).toBeLessThan(block.indexOf("Use pnpm"));

          const elsewhere = yield* turn(threads.main);
          expect(elsewhere).toContain("Use pnpm");
          expect(elsewhere).not.toContain("Label new issues");
        }),
      ),
  );

  it.effect("a long instruction paragraph reaches the turn whole, in several entries", () =>
    inWorld(() =>
      Effect.gen(function* () {
        const paragraph = `${"Check the release notes and the open issues. ".repeat(30)}Then report.`;
        const bot = yield* createBot("Triage", paragraph);
        const { text: block } = yield* (yield* TurnContext.TurnContext).contribute({
          thread: botThread(bot),
          runId: RunId.make("run-long"),
          message: { text: "Anything new?", createdBy: "system" },
          inject: true,
        });
        expect(block).not.toContain("…");
        expect(block.replaceAll("\n- ", " ")).toContain(paragraph);
      }),
    ),
  );

  it.effect("a long line with no spaces is never cut inside an emoji", () =>
    inWorld(() =>
      Effect.gen(function* () {
        const bot = yield* createBot("Triage", `${"x".repeat(599)}\u{1F600}${"y".repeat(100)}`);
        const { text: block } = yield* (yield* TurnContext.TurnContext).contribute({
          thread: botThread(bot),
          runId: RunId.make("run-emoji"),
          message: { text: "Anything new?", createdBy: "system" },
          inject: true,
        });
        expect(block.isWellFormed()).toBe(true);
        expect(block).toContain(`- \u{1F600}${"y".repeat(100)}`);
      }),
    ),
  );

  it.effect("a bot made without a mode stays within the administrator's ceiling", () =>
    inWorld(
      ({ commands }) =>
        Effect.gen(function* () {
          const bot = yield* createBot();
          expect(bot.runtimeMode).toBe("auto-accept-edits");
          expect((yield* Ref.get(commands))[0]).toMatchObject({
            type: "thread.create",
            runtimeMode: "auto-accept-edits",
          });
        }),
      { organization: "Acme", lockedSettings: [], limits: { maxRuntimeMode: "auto-accept-edits" } },
    ),
  );

  it.effect("schedules continue the bot's own thread, and wake runs one now", () =>
    inWorld(({ tasks, ranNow }) =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const bot = yield* createBot();
        const scheduled = yield* bots.schedule(
          {
            id: bot.id,
            prompt: "Check for new releases.",
            schedule: { type: "cron", expression: "0 9 * * 1-5", timeZone: "Europe/London" },
          },
          asPerson,
        );
        const [task] = yield* Ref.get(tasks);
        expect(task).toMatchObject({
          threadId: bot.threadId,
          threadMode: "continue",
          projectId,
          modelSelection,
        });
        expect(scheduled.scheduledTaskIds).toEqual([task?.id]);

        expect(yield* bots.wake(bot.id)).toEqual({ threadId: bot.threadId });
        expect(yield* Ref.get(ranNow)).toEqual([task?.id]);
      }),
    ),
  );

  it.effect("waking a bot with no schedule says what to do", () =>
    inWorld(() =>
      Effect.gen(function* () {
        const bot = yield* createBot();
        const error = yield* (yield* Bots).wake(bot.id).pipe(Effect.flip);
        expect(error.message).toContain("no schedule");
      }),
    ),
  );

  it.effect("renaming a bot renames its thread", () =>
    inWorld(({ commands }) =>
      Effect.gen(function* () {
        const bot = yield* createBot();
        const updated = yield* (yield* Bots).update({ id: bot.id, name: "Release Bot" });
        expect(updated.name).toBe("Release Bot");
        expect((yield* Ref.get(commands)).at(-1)).toMatchObject({
          type: "thread.metadata.update",
          threadId: bot.threadId,
          title: "Release Bot",
        });
      }),
    ),
  );

  it.effect("deleting archives, pauses and retires; restoring undoes exactly that", () =>
    inWorld(({ commands, tasks }) =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const store = yield* MemoryStore.MemoryStore;
        const bot = yield* createBot();
        yield* bots.schedule(
          { id: bot.id, prompt: "Check.", schedule: { type: "interval", everyMs: 3_600_000 } },
          asPerson,
        );
        const own = yield* store.threadContext(botThread(bot));
        const fact = yield* store.remember({
          context: own,
          scope: bot.memoryScope,
          kind: "fact",
          content: "Releases ship on Tuesdays",
          actor: "user",
        });
        const proposal = yield* store.remember({
          context: own,
          scope: bot.memoryScope,
          kind: "fact",
          content: "Releases might slip in December",
          actor: "agent",
        });

        const deleted = yield* bots.delete(bot.id);
        expect(deleted.status).toBe("deleted");
        expect((yield* Ref.get(commands)).at(-1)).toMatchObject({
          type: "thread.archive",
          threadId: bot.threadId,
        });
        expect((yield* Ref.get(tasks)).map((task) => task.enabled)).toEqual([false]);
        const statusOf = (id: string) =>
          store.get(id).pipe(Effect.map((item) => Option.getOrThrow(item).status));
        expect(yield* statusOf(fact.id)).toBe("retired");
        expect(yield* statusOf(proposal.id)).toBe("retired");
        // A deleted bot's thread is an ordinary thread again: no private memory, no instructions.
        expect((yield* store.threadContext(botThread(bot))).botId).toBeNull();
        expect((yield* bots.wake(bot.id).pipe(Effect.flip)).message).toContain("deleted");

        const restored = yield* bots.restore(bot.id);
        expect(restored.status).toBe("active");
        expect((yield* Ref.get(commands)).at(-1)).toMatchObject({
          type: "thread.unarchive",
          threadId: bot.threadId,
        });
        expect((yield* Ref.get(tasks)).map((task) => task.enabled)).toEqual([true]);
        expect(yield* statusOf(fact.id)).toBe("active");
        expect(yield* statusOf(proposal.id)).toBe("pending");
        expect((yield* store.threadContext(botThread(bot))).botId).toBe(bot.id);
      }),
    ),
  );

  it.effect("two deletes at once keep what restoring needs", () =>
    inWorld(({ tasks }) =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const store = yield* MemoryStore.MemoryStore;
        const bot = yield* createBot();
        yield* bots.schedule(
          { id: bot.id, prompt: "Check.", schedule: { type: "interval", everyMs: 3_600_000 } },
          asPerson,
        );
        const fact = yield* store.remember({
          context: yield* store.threadContext(botThread(bot)),
          scope: bot.memoryScope,
          kind: "fact",
          content: "Releases ship on Tuesdays",
          actor: "user",
        });

        yield* Effect.all([bots.delete(bot.id), bots.delete(bot.id)], {
          concurrency: "unbounded",
        });
        yield* bots.restore(bot.id);
        expect((yield* Ref.get(tasks)).map((task) => task.enabled)).toEqual([true]);
        const item = Option.getOrThrow(yield* store.get(fact.id));
        expect(item.status).toBe("active");
      }),
    ),
  );

  it.effect("restoring finishes when a one-time schedule passed while deleted", () =>
    inWorld(({ tasks }) =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const bot = yield* createBot();
        yield* bots.schedule(
          { id: bot.id, prompt: "Check.", schedule: { type: "interval", everyMs: 3_600_000 } },
          asPerson,
        );
        yield* bots.delete(bot.id);
        // The run time passed while the bot was deleted; enabling the task again is refused.
        yield* Ref.update(tasks, (all) =>
          all.map((task) => ({
            ...task,
            schedule: { type: "once" as const, runAt: "1970-01-02T09:00:00.000Z" },
          })),
        );
        yield* TestClock.adjust("3 days");

        const restored = yield* bots.restore(bot.id);
        expect(restored.status).toBe("active");
        expect(restored.unresumedScheduledTaskIds).toEqual(restored.scheduledTaskIds);
        expect((yield* Ref.get(tasks)).map((task) => task.enabled)).toEqual([false]);
      }),
    ),
  );

  it.effect("restoring finishes and names the schedules that refuse to turn back on", () =>
    inWorld(({ tasks, refused }) =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const bot = yield* createBot();
        const every = { type: "interval", everyMs: 3_600_000 } as const;
        yield* bots.schedule({ id: bot.id, prompt: "Check.", schedule: every }, asPerson);
        const scheduled = yield* bots.schedule(
          { id: bot.id, prompt: "On push.", schedule: every },
          asPerson,
        );
        const [kept, blocked] = scheduled.scheduledTaskIds;
        yield* bots.delete(bot.id);
        yield* Ref.set(refused, new Set([blocked!]));

        const restored = yield* bots.restore(bot.id);
        expect(restored.status).toBe("active");
        expect(restored.unresumedScheduledTaskIds).toEqual([blocked]);
        const enabled = (yield* Ref.get(tasks)).map((task) => [task.id, task.enabled]);
        expect(enabled).toEqual([
          [kept, true],
          [blocked, false],
        ]);
      }),
    ),
  );

  it.effect("a schedule or wake that arrives during a delete waits for it, then refuses", () =>
    inWorld(({ tasks, ranNow }) =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const bot = yield* createBot();
        const every = { type: "interval", everyMs: 3_600_000 } as const;
        yield* bots.schedule({ id: bot.id, prompt: "Check.", schedule: every }, asPerson);

        const [, scheduled, woken] = yield* Effect.all(
          [
            bots.delete(bot.id),
            Effect.exit(bots.schedule({ id: bot.id, prompt: "Again.", schedule: every }, asPerson)),
            Effect.exit(bots.wake(bot.id)),
          ],
          { concurrency: "unbounded" },
        );
        // Nothing may run or stay switched on in the thread of a bot that is now deleted.
        expect((yield* Ref.get(tasks)).filter((task) => task.enabled)).toEqual([]);
        expect(yield* Ref.get(ranNow)).toEqual([]);
        expect(scheduled._tag).toBe("Failure");
        expect(woken._tag).toBe("Failure");
      }),
    ),
  );

  it.effect("a bot whose thread won't archive stays as it was", () =>
    inWorld(({ tasks, busy }) =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const store = yield* MemoryStore.MemoryStore;
        const bot = yield* createBot();
        yield* bots.schedule(
          { id: bot.id, prompt: "Check.", schedule: { type: "interval", everyMs: 3_600_000 } },
          asPerson,
        );
        const fact = yield* store.remember({
          context: yield* store.threadContext(botThread(bot)),
          scope: bot.memoryScope,
          kind: "fact",
          content: "Releases ship on Tuesdays",
          actor: "user",
        });
        yield* Ref.set(busy, new Set([bot.threadId]));

        const error = yield* bots.delete(bot.id).pipe(Effect.flip);
        expect(error.message).toBe(
          "This bot can't be deleted while delegated work runs in its thread. Stop that work first, or wait for it to finish.",
        );
        const [after] = yield* bots.list;
        expect(after?.status).toBe("active");
        expect((yield* Ref.get(tasks)).map((task) => task.enabled)).toEqual([true]);
        expect(Option.getOrThrow(yield* store.get(fact.id)).status).toBe("active");
      }),
    ),
  );

  it.effect("every change ticks the change stream", () =>
    inWorld(() =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const changes = yield* bots.changes;
        const ticks = yield* changes.pipe(Stream.take(3), Stream.runCollect, Effect.forkScoped);
        const bot = yield* createBot();
        yield* bots.update({ id: bot.id, instructions: "Watch tags." });
        yield* bots.delete(bot.id);
        expect(Array.from(yield* Fiber.join(ticks))).toHaveLength(3);
      }).pipe(Effect.scoped),
    ),
  );

  it.effect("a schedule added to a bot's thread outside Bots ticks the change stream", () =>
    inWorld(({ tasks, taskListChanged }) =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const bot = yield* createBot();
        yield* bots.schedule(
          { id: bot.id, prompt: "Check.", schedule: { type: "interval", everyMs: 3_600_000 } },
          asPerson,
        );
        const changes = yield* bots.changes;
        const tick = yield* changes.pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped);
        // As Scheduled tasks or schedule_task would: another task on the bot's thread.
        const elsewhere = ScheduledTaskId.make("task-elsewhere");
        yield* Ref.update(tasks, (all) => [...all, { ...all[0]!, id: elsewhere }]);
        yield* PubSub.publish(taskListChanged, undefined);
        expect(Array.from(yield* Fiber.join(tick))).toHaveLength(1);
        expect((yield* bots.list)[0]?.scheduledTaskIds).toContain(elsewhere);
      }).pipe(Effect.scoped),
    ),
  );

  it.effect("a new bot with a deleted bot's name starts empty", () =>
    inWorld(() =>
      Effect.gen(function* () {
        const bots = yield* Bots;
        const store = yield* MemoryStore.MemoryStore;
        const first = yield* createBot();
        yield* store.remember({
          context: yield* store.threadContext(botThread(first)),
          scope: first.memoryScope,
          kind: "fact",
          content: "Old release notes live in docs/old",
          actor: "user",
        });
        yield* bots.delete(first.id);

        const second = yield* createBot();
        expect(second.id).not.toBe(first.id);
        expect(second.threadId).not.toBe(first.threadId);
        const context = yield* store.threadContext(botThread(second));
        expect(yield* store.search({ context, query: "release notes", limit: 5 })).toEqual([]);
      }),
    ),
  );
  it.effect("a narrower caller cannot schedule or change a broader bot", () =>
    inMcpWorld(({ threadModes, tasks }) =>
      Effect.gen(function* () {
        const bot = yield* createBot();
        yield* setCallerModes(threadModes, {
          runtimeMode: "approval-required",
          interactionMode: "default",
        });

        const scheduled = yield* callTool("bot_schedule", {
          id: bot.id,
          prompt: "Push the release.",
          schedule: { type: "interval", everyMs: 3_600_000 },
        });
        const updated = yield* callTool("bot_update", {
          id: bot.id,
          instructions: "Push to main.",
        });
        for (const result of [scheduled, updated]) {
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result.content)).toContain("above this caller's");
        }
        expect(yield* Ref.get(tasks)).toEqual([]);
        const [after] = yield* (yield* Bots).list;
        expect(after?.instructions).toBe("Check for new releases.");
      }),
    ),
  );

  it.effect("a plan-mode caller makes a plan-mode bot, and equal limits may schedule it", () =>
    inMcpWorld(({ threadModes, commands, tasks }) =>
      Effect.gen(function* () {
        yield* setCallerModes(threadModes, { runtimeMode: "full-access", interactionMode: "plan" });
        const created = yield* callTool("bot_create", {
          name: "Planner",
          instructions: "Plan the release.",
          projectId: "project-app",
        });
        expect(created.isError).toBe(false);
        expect((yield* Ref.get(commands))[0]).toMatchObject({
          type: "thread.create",
          interactionMode: "plan",
        });
        const { id } = created.structuredContent as { id: string };
        const [bot] = yield* (yield* Bots).list;
        expect(bot?.interactionMode).toBe("plan");

        const scheduled = yield* callTool("bot_schedule", {
          id,
          prompt: "Plan the next release.",
          schedule: { type: "interval", everyMs: 3_600_000 },
        });
        expect(scheduled.isError).toBe(false);
        expect((yield* Ref.get(tasks))[0]?.interactionMode).toBe("plan");
      }),
    ),
  );

  it.effect("a caller with the bot's own limits may update it", () =>
    inMcpWorld(() =>
      Effect.gen(function* () {
        const bot = yield* createBot();
        const updated = yield* callTool("bot_update", { id: bot.id, instructions: "Watch tags." });
        expect(updated.isError).toBe(false);
        const [after] = yield* (yield* Bots).list;
        expect(after?.instructions).toBe("Watch tags.");
      }),
    ),
  );
});
