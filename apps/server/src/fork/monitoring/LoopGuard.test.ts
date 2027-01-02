import { describe, expect, it } from "@effect/vitest";
import { ProjectId, RunId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Notifications from "../notifications/Notifications.ts";
import { itemEvents, LoopGuard, make } from "./LoopGuard.ts";

const PROJECT = ProjectId.make("project:test");
const THREAD = ThreadId.make("thread:loop");
const TASK = "task:nightly";
const CHILD = ThreadId.make("thread:child");

interface Prompt {
  readonly scheduledTaskId?: string;
  readonly createdBy: "user" | "agent" | "system";
}

const harness = Effect.gen(function* () {
  const prompts = yield* Ref.make<ReadonlyMap<string, Prompt>>(new Map());
  const interrupts = yield* Ref.make<ReadonlyArray<string>>([]);
  const alerts = yield* Ref.make<ReadonlyArray<Notifications.AlertInput>>([]);
  const ended = yield* Ref.make(false);
  const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    // CHILD is a provider-native subagent of THREAD, whose active run is run:1.
    getThreadShell: (threadId) =>
      Effect.succeed({
        projectId: PROJECT,
        title: "Nightly check",
        createdBy: threadId === CHILD ? "agent" : "user",
        activeRunId: threadId === THREAD ? "run:1" : null,
        lineage:
          threadId === CHILD
            ? { parentThreadId: THREAD, relationshipToParent: "subagent" }
            : { parentThreadId: null, relationshipToParent: null },
      } as never),
    getThreadRecords: (_threadId, _fields, filter) =>
      Effect.succeed({
        // `cont:<run>` is a restart continuation of `<run>`.
        runs: (filter?.runIds ?? []).map((id) => ({
          id,
          userMessageId: `prompt:${id}`,
          ...(id.startsWith("cont:") ? { restartContinuationOfRunId: id.slice(5) } : {}),
        })),
      } as never),
    getMessagesById: (_threadId, ids) =>
      Ref.get(prompts).pipe(
        Effect.map(
          (all) =>
            new Map(
              ids.flatMap((id) => {
                const prompt = all.get(id.replace("prompt:", ""));
                return prompt === undefined ? [] : [[id, prompt as never]];
              }),
            ),
        ),
      ),
    interruptThread: (input) =>
      Effect.gen(function* () {
        yield* Ref.update(interrupts, (all) => [...all, input.reason ?? ""]);
        return (yield* Ref.get(ended))
          ? ({ type: "no_active_run" } as const)
          : ({ type: "interrupt_requested" } as never);
      }),
  });
  const tasks = Layer.effect(
    ScheduledTaskService.ScheduledTaskService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return {
        setEnabled: ({ id, enabled }: { readonly id: string; readonly enabled: boolean }) =>
          sql`UPDATE scheduled_tasks SET enabled = ${enabled ? 1 : 0} WHERE task_id = ${id}`.pipe(
            Effect.as({} as never),
            Effect.orDie,
          ),
      } as unknown as ScheduledTaskService.ScheduledTaskService["Service"];
    }),
  );
  const layer = Layer.effect(LoopGuard, make).pipe(
    Layer.provideMerge(threads),
    Layer.provideMerge(tasks),
    Layer.provideMerge(
      Layer.mock(Notifications.Notifications)({
        alert: (input) => Ref.update(alerts, (all) => [...all, input]),
      }),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
  return { prompts, interrupts, alerts, ended, layer };
});

let ordinal = 0;
const event = (runId: string, item: Record<string, unknown>) =>
  ({
    type: "turn-item.updated",
    threadId: THREAD,
    payload: {
      id: `item:${ordinal}`,
      runId: RunId.make(runId),
      parentItemId: null,
      ordinal: ordinal++,
      status: "completed",
      ...item,
    },
  }) as unknown as OrchestrationV2DomainEvent;

const command = (runId: string, input: string, output: string, exitCode = 0) =>
  event(runId, { type: "command_execution", input, output, exitCode });

const steer = (runId: string, createdBy: Prompt["createdBy"]) =>
  event(runId, { type: "user_message", createdBy, inputIntent: "steer" });

/** An enabled task; a `once` schedule with `nextRunAt` null is one that already ran. */
const seedTaskWith = (nextRunAt: string | null, scheduleType = "once") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json,
      project_id, workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
      created_by, creation_source, created_at, updated_at, last_run_status, run_count, next_run_at)
    VALUES (${TASK}, 'Nightly', 'check', 1, ${JSON.stringify({ type: scheduleType })}, ${PROJECT},
      '{}', '{}', 'full-access', 'default',
      'user', 'web', '', '', 'never', 0, ${nextRunAt})`;
  });
const seedTask = seedTaskWith("2026-11-30T02:00:00.000Z");

const taskEnabled = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly enabled: number }>`SELECT enabled FROM scheduled_tasks
    WHERE task_id = ${TASK}`;
  return row?.enabled;
});

describe("LoopGuard", () => {
  it.effect("pauses a scheduled run that repeats the same call, and resume undoes it", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(h.prompts, new Map([["run:1", { scheduledTaskId: TASK, createdBy: "user" }]]));
      yield* Effect.gen(function* () {
        yield* seedTask;
        const guard = yield* LoopGuard;
        for (let i = 0; i < 3; i++) yield* guard.observe(command("run:1", "ls", "secret-output"));
        expect(yield* Ref.get(h.interrupts)).toEqual([]);
        yield* guard.observe(command("run:1", "ls", "secret-output"));
        // Later items of a paused run are not judged again.
        yield* guard.observe(command("run:1", "ls", "secret-output"));

        expect(yield* Ref.get(h.interrupts)).toEqual([
          "Paused: looping (the same command call returned the same result 4 times in a row)",
        ]);
        expect(yield* taskEnabled).toBe(0);
        const [alert] = yield* Ref.get(h.alerts);
        expect(alert).toMatchObject({ id: "loop-pause:run:1", title: "Paused: looping" });
        expect(alert?.body).toContain("Its scheduled task is paused too.");

        const pauses = yield* guard.list;
        expect(pauses).toEqual([
          {
            threadId: THREAD,
            runId: "run:1",
            pattern: "action_observation",
            repetitions: 4,
            tool: "command",
            scheduledTaskId: ScheduledTaskId.make(TASK),
            pausedAt: expect.any(Number),
          },
        ]);
        expect(JSON.stringify(pauses)).not.toContain("secret-output");

        yield* guard.clear({ threadId: THREAD, resume: true });
        expect(yield* taskEnabled).toBe(1);
        expect(yield* guard.list).toEqual([]);
        const again = yield* guard.clear({ threadId: THREAD, resume: false }).pipe(Effect.flip);
        expect(again.reason).toBe("This thread has no paused loop.");
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect(
    "a one-time task that already ran is not paused, so resume has nothing to fail on",
    () =>
      Effect.gen(function* () {
        const h = yield* harness;
        yield* Ref.set(
          h.prompts,
          new Map([["run:1", { scheduledTaskId: TASK, createdBy: "user" }]]),
        );
        yield* Effect.gen(function* () {
          yield* seedTaskWith(null);
          const guard = yield* LoopGuard;
          for (let i = 0; i < 4; i++) yield* guard.observe(command("run:1", "ls", "same"));
          expect(yield* Ref.get(h.interrupts)).toHaveLength(1);
          expect((yield* guard.list)[0]?.scheduledTaskId).toBeNull();
          expect((yield* Ref.get(h.alerts))[0]?.body).not.toContain("scheduled task");
          yield* guard.clear({ threadId: THREAD, resume: true });
          expect(yield* taskEnabled).toBe(1);
        }).pipe(Effect.provide(h.layer));
      }),
  );

  it.effect("a webhook task, which has no next time but runs on every delivery, is paused", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(h.prompts, new Map([["run:1", { scheduledTaskId: TASK, createdBy: "user" }]]));
      yield* Effect.gen(function* () {
        yield* seedTaskWith(null, "webhook");
        const guard = yield* LoopGuard;
        for (let i = 0; i < 4; i++) yield* guard.observe(command("run:1", "ls", "same"));
        expect(yield* taskEnabled).toBe(0);
        expect((yield* guard.list)[0]?.scheduledTaskId).toBe(TASK);
        yield* guard.clear({ threadId: THREAD, resume: true });
        expect(yield* taskEnabled).toBe(1);
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect("a restart continuation of a scheduled run pauses that run's task", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(
        h.prompts,
        new Map<string, Prompt>([
          ["run:1", { scheduledTaskId: TASK, createdBy: "user" }],
          ["cont:run:1", { createdBy: "agent" }],
          ["cont:cont:run:1", { createdBy: "agent" }],
        ]),
      );
      yield* Effect.gen(function* () {
        yield* seedTask;
        const guard = yield* LoopGuard;
        for (let i = 0; i < 4; i++) yield* guard.observe(command("cont:cont:run:1", "ls", "same"));
        expect(yield* taskEnabled).toBe(0);
        expect((yield* guard.list)[0]?.scheduledTaskId).toBe(TASK);
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect("follows a subagent's child thread as part of its parent's run", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(h.prompts, new Map([["run:1", { scheduledTaskId: TASK, createdBy: "user" }]]));
      yield* Effect.gen(function* () {
        yield* seedTask;
        const guard = yield* LoopGuard;
        const childCommand = (output: string) =>
          ({
            ...command("ignored", "ls", output),
            threadId: CHILD,
            payload: { ...(command("ignored", "ls", output).payload as object), runId: null },
          }) as unknown as OrchestrationV2DomainEvent;
        // The parent's own calls and the child's are separate windows.
        for (let i = 0; i < 3; i++) {
          yield* guard.observe(childCommand("same"));
          yield* guard.observe(command("run:1", "ls", "same"));
        }
        expect(yield* Ref.get(h.interrupts)).toEqual([]);
        yield* guard.observe(childCommand("same"));
        expect(yield* Ref.get(h.interrupts)).toHaveLength(1);
        expect((yield* guard.list)[0]).toMatchObject({ threadId: THREAD, runId: "run:1" });
        expect(yield* taskEnabled).toBe(0);
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect("tells every client when a pause is recorded or cleared", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(h.prompts, new Map([["run:1", { createdBy: "agent" }]]));
      yield* Effect.gen(function* () {
        const guard = yield* LoopGuard;
        const changes = yield* guard.changes;
        for (let i = 0; i < 4; i++) yield* guard.observe(command("run:1", "ls", "same"));
        yield* guard.clear({ threadId: THREAD, resume: false });
        expect(yield* changes.pipe(Stream.take(2), Stream.runCollect)).toEqual([1, 2]);
      }).pipe(Effect.provide(h.layer), Effect.scoped);
    }),
  );

  it.effect("dismiss leaves the scheduled task paused", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(h.prompts, new Map([["run:1", { scheduledTaskId: TASK, createdBy: "user" }]]));
      yield* Effect.gen(function* () {
        yield* seedTask;
        const guard = yield* LoopGuard;
        for (let i = 0; i < 4; i++) yield* guard.observe(command("run:1", "make", "boom", 2));
        expect((yield* guard.list)[0]?.pattern).toBe("action_observation");
        yield* guard.clear({ threadId: THREAD, resume: false });
        expect(yield* taskEnabled).toBe(0);
        expect(yield* guard.list).toEqual([]);
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect("a later run that completes clears the pause, unless its task is still paused", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(
        h.prompts,
        new Map([
          ["run:1", { createdBy: "agent" }],
          ["run:3", { scheduledTaskId: TASK, createdBy: "user" }],
        ]),
      );
      yield* Effect.gen(function* () {
        yield* seedTask;
        const guard = yield* LoopGuard;
        const runEnded = (id: string, status: string) =>
          guard.observe({
            type: "run.updated",
            threadId: THREAD,
            payload: { id: RunId.make(id), status },
          } as unknown as OrchestrationV2DomainEvent);
        for (let i = 0; i < 4; i++) yield* guard.observe(command("run:1", "ls", "same"));
        // The paused run's own end is its interrupt, not a run that finished normally.
        yield* runEnded("run:1", "interrupted");
        expect(yield* guard.list).toHaveLength(1);
        yield* runEnded("run:2", "failed");
        expect(yield* guard.list).toHaveLength(1);
        yield* runEnded("run:2", "completed");
        expect(yield* guard.list).toEqual([]);

        // A pause that also paused a task keeps its Resume until the task is on again.
        for (let i = 0; i < 4; i++) yield* guard.observe(command("run:3", "ls", "same"));
        expect(yield* taskEnabled).toBe(0);
        yield* runEnded("run:4", "completed");
        expect(yield* guard.list).toHaveLength(1);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE scheduled_tasks SET enabled = 1 WHERE task_id = ${TASK}`;
        yield* runEnded("run:5", "completed");
        expect(yield* guard.list).toEqual([]);
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect("never judges a run the user started or took over", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(
        h.prompts,
        new Map<string, Prompt>([
          ["run:user", { createdBy: "user" }],
          ["run:agent", { createdBy: "agent" }],
        ]),
      );
      yield* Effect.gen(function* () {
        const guard = yield* LoopGuard;
        for (let i = 0; i < 6; i++) yield* guard.observe(command("run:user", "ls", "same"));
        yield* guard.observe(steer("run:agent", "user"));
        for (let i = 0; i < 6; i++) yield* guard.observe(command("run:agent", "ls", "same"));
        expect(yield* Ref.get(h.interrupts)).toEqual([]);
        expect(yield* guard.list).toEqual([]);
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect(
    "an agent's message starts a fresh window; a run that already ended is left alone",
    () =>
      Effect.gen(function* () {
        const h = yield* harness;
        yield* Ref.set(h.prompts, new Map([["run:wf", { createdBy: "system" }]]));
        yield* Effect.gen(function* () {
          const guard = yield* LoopGuard;
          for (let i = 0; i < 3; i++) yield* guard.observe(command("run:wf", "ls", "same"));
          yield* guard.observe(steer("run:wf", "agent"));
          for (let i = 0; i < 3; i++) yield* guard.observe(command("run:wf", "ls", "same"));
          expect(yield* Ref.get(h.interrupts)).toEqual([]);
          yield* Ref.set(h.ended, true);
          yield* guard.observe(command("run:wf", "ls", "same"));
          expect(yield* Ref.get(h.interrupts)).toHaveLength(1);
          expect(yield* guard.list).toEqual([]);
          expect(yield* Ref.get(h.alerts)).toEqual([]);
        }).pipe(Effect.provide(h.layer));
      }),
  );
});

it.effect("repeated web searches whose results the provider does not report never pause", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    yield* Ref.set(
      h.prompts,
      new Map([["run:search", { scheduledTaskId: TASK, createdBy: "user" }]]),
    );
    yield* Effect.gen(function* () {
      const guard = yield* LoopGuard;
      for (let i = 0; i < 6; i++) {
        yield* guard.observe(
          event("run:search", { type: "web_search", patterns: ["effect docs"] }),
        );
      }
      expect(yield* Ref.get(h.interrupts)).toEqual([]);
      // Reported results that repeat are still a loop.
      for (let i = 0; i < 4; i++) {
        yield* guard.observe(
          event("run:search", { type: "web_search", patterns: ["effect docs"], results: [] }),
        );
      }
      expect(yield* Ref.get(h.interrupts)).toHaveLength(1);
    }).pipe(Effect.provide(h.layer));
  }),
);

describe("itemEvents", () => {
  const item = (fields: Record<string, unknown>) =>
    ({ id: "item:x", status: "completed", ...fields }) as never;

  it("reads a failed command as an error and skips unfinished or streaming items", () => {
    const events = itemEvents(item({ type: "command_execution", input: "x", exitCode: 1 }));
    expect(events?.map((entry) => entry.kind)).toEqual(["action", "error"]);
    expect(itemEvents(item({ type: "command_execution", input: "x", status: "running" }))).toBe(
      null,
    );
    expect(itemEvents(item({ type: "assistant_message", streaming: true }))).toBe(null);
    expect(itemEvents(item({ type: "reasoning", streaming: false }))).toBe(null);
  });

  it("never matches a result whose output was withheld", () => {
    const withheld = (id: string) =>
      itemEvents(
        item({ id, type: "dynamic_tool", toolName: "t", input: {}, outputOmitted: true }),
      )?.[1];
    expect(withheld("item:a")).not.toEqual(withheld("item:b"));
  });

  it("never fingerprints distinct file_change edits identically when provider omits diffStr/newStr", () => {
    const a = itemEvents(item({ id: "fc:1", type: "file_change", fileName: "a.ts" }))?.[0];
    const b = itemEvents(item({ id: "fc:2", type: "file_change", fileName: "a.ts" }))?.[0];
    expect(a).not.toEqual(b);
  });

  it("treats subagent, notification, and todo_list items as activity that breaks monologue streaks", () => {
    expect(itemEvents(item({ id: "s:1", type: "subagent", status: "idle" }))).toEqual([
      { kind: "observation", callId: "s:1", tool: "subagent", key: "s:1" },
    ]);
    expect(itemEvents(item({ id: "n:1", type: "notification", status: "completed" }))).toEqual([
      { kind: "observation", callId: "n:1", tool: "notification", key: "n:1" },
    ]);
  });
});

describe("LoopGuard false-positive regressions", () => {
  it.effect("never pauses a restart continuation or provider continuation of a user thread", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* Ref.set(
        h.prompts,
        new Map<string, Prompt & { readonly creationSource?: string }>([
          ["run:user", { createdBy: "user" }],
          ["cont:run:user", { createdBy: "agent", creationSource: "server" }],
          ["run:prov", { createdBy: "agent", creationSource: "provider" }],
        ]),
      );
      yield* Effect.gen(function* () {
        const guard = yield* LoopGuard;
        for (let i = 0; i < 6; i++) {
          yield* guard.observe(command("cont:run:user", "ls", "same"));
          yield* guard.observe(command("run:prov", "ls", "same"));
        }
        expect(yield* Ref.get(h.interrupts)).toEqual([]);
      }).pipe(Effect.provide(h.layer));
    }),
  );

  it.effect(
    "never pauses an automated run for 4 edits to the same file when diffStr/newStr are omitted",
    () =>
      Effect.gen(function* () {
        const h = yield* harness;
        yield* Ref.set(h.prompts, new Map([["run:1", { createdBy: "agent" }]]));
        yield* Effect.gen(function* () {
          const guard = yield* LoopGuard;
          for (let i = 0; i < 6; i++) {
            yield* guard.observe(event("run:1", { type: "file_change", fileName: "bench.py" }));
          }
          expect(yield* Ref.get(h.interrupts)).toEqual([]);
        }).pipe(Effect.provide(h.layer));
      }),
  );

  it.effect(
    "never triggers monologue when assistant messages are interspersed with subagent or notification items",
    () =>
      Effect.gen(function* () {
        const h = yield* harness;
        yield* Ref.set(h.prompts, new Map([["run:1", { createdBy: "agent" }]]));
        yield* Effect.gen(function* () {
          const guard = yield* LoopGuard;
          for (let i = 0; i < 5; i++) {
            yield* guard.observe(event("run:1", { type: "assistant_message", streaming: false }));
            yield* guard.observe(event("run:1", { type: "subagent", status: "idle" }));
          }
          expect(yield* Ref.get(h.interrupts)).toEqual([]);
        }).pipe(Effect.provide(h.layer));
      }),
  );
});
