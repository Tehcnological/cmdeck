import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

// Orchestrator.ts imports this file too; its bindings are only used when the gate runs.
import {
  OrchestratorDispatchError,
  threadHasUnfinishedWork,
} from "../../orchestration-v2/Orchestrator.ts";
import type { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";

/** Auto-archive: runs under the thread's dispatch lock, so a run that started meanwhile wins. */
export const archiveIdleGate = Effect.fn("WorktreeAutoArchive.idleGate")(function* (
  command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.archive" }>,
  projectionStore: ProjectionStoreV2["Service"],
) {
  if (command.expectedIdle !== true) return;
  const work = yield* projectionStore
    .getThreadRecords(command.threadId, ["runs", "runtimeRequests"], { turnItemTypes: [] })
    .pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause,
          }),
      ),
    );
  if (threadHasUnfinishedWork(work))
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Thread ${command.threadId} has work in progress, so it was not archived.`,
    });
});
