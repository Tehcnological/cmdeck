import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { WorkLedgerError } from "@t3tools/contracts/fork";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import type * as WorkLedger from "./WorkLedger.ts";

/** How long a stop may take to reach every delegated task before archiving is called off. */
export const STOP_WORKERS_SETTLE_MS = 15_000;

/**
 * Stops a conductor's workers before it is archived: Stop on the conductor stops every task it
 * delegated, then each worker bound to one of its open items is stopped too, for one started
 * some other way. A worker that is already idle or gone is skipped. Returns once no delegated
 * task is running, since the orchestrator refuses to archive a thread until then.
 */
export const stopWorkers = Effect.fn("WorkLedger.stopWorkers")(function* (
  ledger: WorkLedger.WorkLedger["Service"],
  threads: ThreadManagement.ThreadManagementService["Service"],
  random: SecureRandom.SecureRandom["Service"],
  conductorThreadId: ThreadId,
) {
  const failure = (error: { readonly message: string }) =>
    new WorkLedgerError({ reason: error.message });
  const items = yield* ledger.list(conductorThreadId).pipe(Effect.mapError(failure));
  const workers = [
    ...new Set(
      items.flatMap((item) =>
        item.state === "open" && item.workerThreadId !== null ? [item.workerThreadId] : [],
      ),
    ),
  ];
  const stop = (threadId: ThreadId) =>
    random.uuidV4().pipe(
      Effect.flatMap((uuid) =>
        threads.dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`cmdeck-work-stop:${uuid}`),
          threadId,
          reason: "The user stopped this conductor's workers to archive it.",
        }),
      ),
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logDebug("A conductor's worker could not be stopped", cause).pipe(Effect.as(false)),
      ),
    );
  // Mirrors the orchestrator's archive guard.
  const delegatedTasksRunning = threads.getThreadRecords(conductorThreadId, ["subagents"]).pipe(
    Effect.map(({ subagents }) =>
      subagents.some(
        (task) =>
          task.origin === "app_owned" &&
          task.childThreadId !== null &&
          isOrchestrationV2WorkActive(task.status),
      ),
    ),
    Effect.mapError(failure),
  );
  // Taken before the stops, so a task settling before the subscription still replays.
  const afterSequence = yield* threads
    .getThreadEventSequence(conductorThreadId)
    .pipe(Effect.mapError(failure));
  yield* stop(conductorThreadId);
  const stopped = yield* Effect.forEach(workers, stop);
  if (yield* delegatedTasksRunning) {
    yield* threads
      .streamStoredEventsFrom({
        threadId: conductorThreadId,
        afterSequence,
        eventType: "subagent.updated",
      })
      .pipe(
        Stream.mapError(failure),
        Stream.mapEffect(() => delegatedTasksRunning),
        Stream.filter((running) => !running),
        Stream.runHead,
        Effect.timeoutOption(Duration.millis(STOP_WORKERS_SETTLE_MS)),
      );
    if (yield* delegatedTasksRunning) {
      return yield* new WorkLedgerError({
        reason: "The workers are still stopping. Archive the conductor again in a moment.",
      });
    }
  }
  return { stopped: stopped.filter(Boolean).length };
});
