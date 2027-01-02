// oxlint-disable effecttsgo/node-builtin-import -- fingerprints turn items synchronously in a pure mapper.
// Fork-only. Stuck-loop detector (WI-4.08): follows each autonomous run's turn items as they finish
// (scheduled tasks, monitor loops, bots, workflow and agent-sent turns; never a turn the user
// started) and pauses a run that loops: interrupts it, pauses its scheduled task, records why and
// notifies. Only fingerprints of tool calls are held, in memory, for the run's last few steps.
import * as NodeCrypto from "node:crypto";

import { CommandId, type RunId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type LoopPause, type LoopPauseClearInput, LoopPauseError } from "@t3tools/contracts/fork";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as Notifications from "../notifications/Notifications.ts";
import {
  describeStuck,
  detectStuck,
  type LoopEvent,
  MAX_EVENTS_TO_SCAN,
  type StuckVerdict,
} from "./stuckDetector.ts";

/** Cleared pauses are kept this long, for a later look at why a run stopped. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** Runs followed at once; past this the oldest is dropped (a run whose end was missed). */
const MAX_RUNS = 500;
const ENDED_RUN = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);

export class LoopGuard extends Context.Service<
  LoopGuard,
  {
    /** Follows one stored orchestration event. Never fails. */
    readonly observe: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** Threads paused for looping that no one has resumed or dismissed yet, newest first. */
    readonly list: Effect.Effect<ReadonlyArray<LoopPause>, LoopPauseError>;
    /** Clears a thread's pause; `resume` also turns its paused scheduled task back on. */
    readonly clear: (input: LoopPauseClearInput) => Effect.Effect<void, LoopPauseError>;
    /** Ticks after a pause is recorded or cleared, so every client reads the list again. */
    readonly changes: Effect.Effect<Stream.Stream<number>, never, Scope.Scope>;
  }
>()("t3/fork/monitoring/LoopGuard") {}

const MAX_DIGEST_SAMPLE = 8_192;

const digest = (value: unknown) => {
  const raw = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  const sample =
    raw.length <= MAX_DIGEST_SAMPLE
      ? raw
      : `${raw.slice(0, 6_144)}:${raw.length}:${raw.slice(-2_048)}`;
  return NodeCrypto.createHash("sha256").update(sample).digest("base64url");
};

const WAIT_POLL_TOOLS = new Set([
  "t3_background_wait",
  "mcp__t3-code__t3_background_wait",
  "manage_task",
  "Run manage_task",
]);

const toolCall = (
  callId: string,
  tool: string,
  input: unknown,
  result: unknown,
  failed: boolean,
): ReadonlyArray<LoopEvent> => [
  { kind: "action", callId, tool, key: digest(input) },
  { kind: failed ? "error" : "observation", callId, tool, key: digest(result) },
];

/** The detector's view of a finished turn item; null for anything it ignores. */
export function itemEvents(item: OrchestrationV2TurnItem): ReadonlyArray<LoopEvent> | null {
  // Non-tool activity items break monologue streaks without ever matching each other as loops.
  if (
    item.type === "subagent" ||
    item.type === "notification" ||
    item.type === "todo_list" ||
    item.type === "user_input_request"
  ) {
    return [{ kind: "observation", callId: item.id, tool: item.type, key: item.id }];
  }
  if (item.status !== "completed" && item.status !== "failed") return null;
  const failed = item.status === "failed";
  switch (item.type) {
    case "assistant_message":
      return item.streaming ? null : [{ kind: "agent_message" }];
    case "compaction":
      return [{ kind: "condensation" }];
    case "command_execution":
      return toolCall(
        item.id,
        "command",
        item.input,
        // Output withheld from this copy is never equal to another call's.
        item.outputOmitted === true ? item.id : [item.exitCode ?? null, item.output ?? ""],
        failed || (item.exitCode ?? 0) !== 0 || item.outputIndicatesFailure === true,
      );
    case "dynamic_tool": {
      const toolName = item.toolName ?? "tool";
      const omitOutput = item.outputOmitted === true || (!failed && WAIT_POLL_TOOLS.has(toolName));
      return toolCall(
        item.id,
        toolName,
        item.input,
        omitOutput ? item.id : (item.output ?? null),
        failed,
      );
    }
    // Results a provider does not report (Codex web searches) are unknown, like withheld output.
    case "file_search":
      return toolCall(item.id, "file_search", item.pattern, item.results ?? item.id, failed);
    case "web_search":
      return toolCall(item.id, "web_search", item.patterns, item.results ?? item.id, failed);
    case "file_change":
      // Providers such as ACP/Antigravity omit diffStr/newStr; distinct successful edits to the
      // same file without diff payloads must not fingerprint identically as a loop.
      return toolCall(
        item.id,
        "file_change",
        !failed && item.diffStr == null && item.newStr == null
          ? [item.fileName, item.id]
          : [item.fileName, item.diffStr ?? null, item.newStr ?? null],
        null,
        failed,
      );
    default:
      return null;
  }
}

/** A turn started by a scheduled task, a workflow or another agent, not by a person. */
const isAutomated = (message: {
  readonly scheduledTaskId?: string | undefined;
  readonly createdBy: string;
}) => message.scheduledTaskId !== undefined || message.createdBy !== "user";

interface RunWatch {
  automated: boolean;
  scheduledTaskId: string | null;
  paused: boolean;
  readonly userMessages: Set<string>;
  /** One window per agent in the run (the main one and each subagent), keyed by turn item. */
  readonly windows: Map<string, Map<string, { ordinal: number; events: ReadonlyArray<LoopEvent> }>>;
}

interface PauseRow {
  readonly thread_id: string;
  readonly run_id: string;
  readonly pattern: LoopPause["pattern"];
  readonly repetitions: number;
  readonly tool: string | null;
  readonly scheduled_task_id: string | null;
  readonly paused_at: number;
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const notifications = yield* Effect.serviceOption(Notifications.Notifications);
  const runs = new Map<string, RunWatch>();
  const changed = yield* PubSub.unbounded<void>();
  const changeCount = { value: 0 };

  const promptOf = Effect.fn("LoopGuard.promptOf")(function* (threadId: ThreadId, runId: RunId) {
    const { runs: found } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runIds: [runId],
    });
    const run = found.find((candidate) => candidate.id === runId);
    const prompt =
      run === undefined
        ? undefined
        : (yield* threads.getMessagesById(threadId, [run.userMessageId])).get(run.userMessageId);
    return { run, prompt };
  });

  /** Whether the run's prompt came from automation, read once when the run is first seen. */
  const watch = Effect.fn("LoopGuard.watch")(function* (threadId: ThreadId, runId: RunId) {
    const known = runs.get(runId);
    if (known !== undefined) return known;
    const { run, prompt } = yield* promptOf(threadId, runId);
    // A restart continuation's prompt is the server's: both its task and whether the user
    // started it come from the run it continues.
    let scheduledTaskId = prompt?.scheduledTaskId;
    let originPrompt = prompt;
    let source = run?.restartContinuationOfRunId;
    for (let hops = 0; source !== undefined && hops < 8; hops++) {
      const earlier = yield* promptOf(threadId, source);
      if (scheduledTaskId === undefined) scheduledTaskId = earlier.prompt?.scheduledTaskId;
      if (earlier.prompt !== undefined) originPrompt = earlier.prompt;
      source = earlier.run?.restartContinuationOfRunId;
    }
    let automated =
      scheduledTaskId !== undefined || (originPrompt !== undefined && isAutomated(originPrompt));
    // A provider continuation turn (e.g. Antigravity/ACP waking after a native subagent or
    // background command) inside an interactive user thread is still the user's session.
    if (automated && scheduledTaskId === undefined && originPrompt?.creationSource === "provider") {
      const shell = yield* threads.getThreadShell(threadId);
      if (shell?.createdBy === "user" && shell.lineage.relationshipToParent !== "subagent") {
        automated = false;
      }
    }
    const entry: RunWatch = {
      automated,
      scheduledTaskId: scheduledTaskId ?? null,
      paused: false,
      userMessages: new Set(),
      windows: new Map(),
    };
    if (runs.size >= MAX_RUNS) runs.delete(runs.keys().next().value!);
    runs.set(runId, entry);
    return entry;
  });

  const pause = Effect.fn("LoopGuard.pause")(function* (
    threadId: ThreadId,
    runId: RunId,
    entry: RunWatch,
    verdict: StuckVerdict,
  ) {
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null) return;
    const why = describeStuck(verdict);
    const stopped = yield* threads.interruptThread({
      projectId: shell.projectId,
      threadId,
      runId,
      commandId: CommandId.make(`loop-guard:${runId}`),
      reason: `Paused: looping (${why})`,
    });
    // A run that ended on its own was not stuck after all.
    if (stopped.type !== "interrupt_requested") return;
    let pausedTask: string | null = null;
    if (entry.scheduledTaskId !== null) {
      // A one-time task that already ran could not be turned back on, so Resume would always
      // fail. Webhook and event tasks have no next time either but run again on the next trigger.
      const [task] = yield* sql<{ readonly enabled: number }>`SELECT enabled FROM scheduled_tasks
        WHERE task_id = ${entry.scheduledTaskId}
          AND (next_run_at IS NOT NULL OR json_extract(schedule_json, '$.type') IS NOT 'once')`;
      if (task?.enabled === 1) {
        yield* scheduledTasks.setEnabled({
          id: ScheduledTaskId.make(entry.scheduledTaskId),
          enabled: false,
        });
        pausedTask = entry.scheduledTaskId;
      }
    }
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO loop_pauses ${sql.insert({
      thread_id: threadId,
      run_id: runId,
      pattern: verdict.pattern,
      repetitions: verdict.repetitions,
      tool: verdict.tool,
      scheduled_task_id: pausedTask,
      paused_at: now,
      cleared_at: null,
    })} ON CONFLICT (thread_id, run_id) DO NOTHING`;
    yield* sql`DELETE FROM loop_pauses WHERE cleared_at < ${now - KEPT_MS}`;
    yield* PubSub.publish(changed, undefined);
    if (Option.isSome(notifications)) {
      yield* notifications.value.alert({
        id: `loop-pause:${runId}`,
        title: "Paused: looping",
        body: `${shell.title || "A thread"}: stopped because ${why}.${pausedTask === null ? "" : " Its scheduled task is paused too."} Open the thread to resume or dismiss.`,
        projectId: shell.projectId,
        threadId,
      });
    }
  });

  const onItem = Effect.fn("LoopGuard.onItem")(function* (
    threadId: ThreadId,
    runId: RunId,
    item: OrchestrationV2TurnItem,
    windowKey: string,
  ) {
    const entry = yield* watch(threadId, runId);
    if (item.type === "user_message") {
      if (entry.userMessages.has(item.id)) return;
      entry.userMessages.add(item.id);
      // New input starts a fresh window; a person writing into the run takes it over.
      entry.windows.clear();
      entry.automated &&= isAutomated(item);
      return;
    }
    if (!entry.automated || entry.paused) return;
    const events = itemEvents(item);
    if (events === null) return;
    const window = entry.windows.get(windowKey) ?? new Map();
    entry.windows.set(windowKey, window);
    window.set(item.id, { ordinal: item.ordinal, events });
    const ordered = [...window.entries()].toSorted(([, a], [, b]) => a.ordinal - b.ordinal);
    for (const [id] of ordered.slice(0, -MAX_EVENTS_TO_SCAN)) window.delete(id);
    const verdict = detectStuck(ordered.flatMap(([, step]) => step.events));
    if (verdict === null) return;
    entry.paused = true;
    yield* pause(threadId, runId, entry, verdict);
  });

  /** A provider-native subagent's child thread runs inside its parent thread's active run. */
  const parentRun = Effect.fn("LoopGuard.parentRun")(function* (childThreadId: ThreadId) {
    const child = yield* threads.getThreadShell(childThreadId);
    const parentId =
      child?.lineage.relationshipToParent === "subagent" ? child.lineage.parentThreadId : null;
    if (parentId === null || parentId === undefined) return undefined;
    const parent = yield* threads.getThreadShell(parentId);
    const runId = parent?.activeRunId;
    return runId === null || runId === undefined ? undefined : { threadId: parentId, runId };
  });

  const onChildItem = Effect.fn("LoopGuard.onChildItem")(function* (
    childThreadId: ThreadId,
    item: OrchestrationV2TurnItem,
  ) {
    if (item.type === "user_message" || itemEvents(item) === null) return;
    const owner = yield* parentRun(childThreadId);
    if (owner === undefined) return;
    yield* onItem(owner.threadId, owner.runId, item, `child:${childThreadId}`);
  });

  /**
   * A later run that completed shows the thread works again, so its pause is stale. A pause whose
   * scheduled task is still off stays, since its Resume is what turns the task back on.
   */
  const clearAfterCompleted = Effect.fn("LoopGuard.clearAfterCompleted")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const cleared = yield* sql`UPDATE loop_pauses SET cleared_at = ${now}
      WHERE thread_id = ${threadId} AND run_id <> ${runId} AND cleared_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM scheduled_tasks
          WHERE task_id = loop_pauses.scheduled_task_id AND enabled = 0)
      RETURNING run_id`;
    if (cleared.length > 0) yield* PubSub.publish(changed, undefined);
  });

  const observe: LoopGuard["Service"]["observe"] = (event) => {
    if (event.type === "run.updated" && ENDED_RUN.has(event.payload.status)) {
      runs.delete(event.payload.id);
      return event.payload.status === "completed"
        ? clearAfterCompleted(event.threadId, event.payload.id).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("The loop detector could not clear a stale pause", { cause }),
            ),
          )
        : Effect.void;
    }
    if (event.type !== "turn-item.updated") return Effect.void;
    const item = event.payload;
    return (
      item.runId === null
        ? onChildItem(event.threadId, item)
        : onItem(event.threadId, item.runId, item, item.parentItemId ?? "")
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("The loop detector could not follow a turn item", { cause }),
      ),
    );
  };

  const failsTo = (what: string) =>
    Effect.mapError(
      (cause: { readonly message: string }) =>
        new LoopPauseError({ reason: `Could not ${what}: ${cause.message}` }),
    );

  const list: LoopGuard["Service"]["list"] = sql<PauseRow>`SELECT thread_id, run_id, pattern,
      repetitions, tool, scheduled_task_id, paused_at
    FROM loop_pauses WHERE cleared_at IS NULL ORDER BY paused_at DESC`.pipe(
    Effect.map((rows) =>
      rows.map((row): LoopPause => ({
        threadId: ThreadId.make(row.thread_id),
        runId: row.run_id as RunId,
        pattern: row.pattern,
        repetitions: row.repetitions,
        tool: row.tool,
        scheduledTaskId:
          row.scheduled_task_id === null ? null : ScheduledTaskId.make(row.scheduled_task_id),
        pausedAt: row.paused_at,
      })),
    ),
    failsTo("read paused loops"),
  );

  const clear: LoopGuard["Service"]["clear"] = Effect.fn("LoopGuard.clear")(function* ({
    threadId,
    resume,
  }) {
    const rows = yield* sql<{ readonly scheduled_task_id: string | null }>`SELECT
        scheduled_task_id FROM loop_pauses WHERE thread_id = ${threadId} AND cleared_at IS NULL`.pipe(
      failsTo("read the paused loop"),
    );
    if (rows.length === 0) {
      return yield* new LoopPauseError({ reason: "This thread has no paused loop." });
    }
    if (resume) {
      for (const { scheduled_task_id: taskId } of rows) {
        if (taskId === null) continue;
        // A task deleted since has nothing to resume.
        const exists = yield* sql`SELECT 1 FROM scheduled_tasks WHERE task_id = ${taskId}`.pipe(
          failsTo("read the scheduled task"),
        );
        if (exists.length === 0) continue;
        yield* scheduledTasks
          .setEnabled({ id: ScheduledTaskId.make(taskId), enabled: true })
          .pipe(failsTo("turn the scheduled task back on"));
      }
    }
    const now = yield* Clock.currentTimeMillis;
    yield* sql`UPDATE loop_pauses SET cleared_at = ${now}
      WHERE thread_id = ${threadId} AND cleared_at IS NULL`.pipe(failsTo("clear the pause"));
    yield* PubSub.publish(changed, undefined);
  });

  const changes: LoopGuard["Service"]["changes"] = PubSub.subscribe(changed).pipe(
    Effect.map((subscription) =>
      Stream.fromSubscription(subscription).pipe(Stream.map(() => ++changeCount.value)),
    ),
  );

  return LoopGuard.of({ observe, list, clear, changes });
});

/** Follows every stored orchestration event from server start. */
export const layer = Layer.effect(
  LoopGuard,
  Effect.gen(function* () {
    const guard = yield* make;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* forkParked(
      Stream.runForEach(threads.streamDomainEvents, guard.observe).pipe(
        Effect.catchCause((cause) => Effect.logWarning("loop detector stream failed", { cause })),
      ),
    );
    return guard;
  }),
);
