// Ported from getpaseo/paseo@74c33b03d34f packages/server/src/server/auto-archive-on-merge (Apache-2.0).
// Changes: driven by linked pull request sync; archives the thread (reversible) instead of
// removing the worktree; a kept worktree gets a note in its thread.
import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { makeIsManagedWorktreePath } from "../../worktreesDirectory.ts";
import { git } from "./worktreeInclude.ts";

const DAY_MS = 86_400_000;
const BUSY = "the agent is still working";

/** Why the worktree must stay, or null when it is clean, on its branch and fully pushed. */
export async function worktreeKeepReason(
  cwd: string,
  branch: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const head = await git(
    cwd,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    undefined,
    signal,
  ).catch(() => "");
  if (head.trim() !== branch) return `it is no longer on ${branch}`;
  const status = await git(
    cwd,
    ["status", "--porcelain", "-z", "--untracked-files=all"],
    undefined,
    signal,
  );
  if (status !== "") return "it has uncommitted or untracked changes";
  const unpushed = await git(
    cwd,
    ["rev-list", "--max-count=1", "HEAD", "--not", "--remotes"],
    undefined,
    signal,
  );
  if (unpushed.trim() !== "") return "it has commits that are not pushed";
  return null;
}

export const archiveCommand = (threadId: ThreadId, uuid: string) =>
  ({
    type: "thread.archive",
    commandId: CommandId.make(`server:auto-archive:${threadId}:${uuid}`),
    threadId,
    // Re-checked under the thread's dispatch lock: a run started during the Git checks wins.
    expectedIdle: true,
  }) as const;

export interface AutoArchiveDeps<E> {
  readonly enabled: Effect.Effect<boolean>;
  readonly thread: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Pick<
      OrchestrationV2ThreadShell,
      "id" | "archivedAt" | "worktreePath" | "branch" | "activeRunId" | "latestRunId"
    > | null,
    E
  >;
  readonly isManagedWorktree: (path: string) => Effect.Effect<boolean>;
  readonly keepReason: (worktreePath: string, branch: string) => Effect.Effect<string | null>;
  readonly archive: (threadId: ThreadId) => Effect.Effect<void, E>;
  readonly note: (threadId: ThreadId, runId: RunId, message: string) => Effect.Effect<void, E>;
}

/** Archives a merged pull request's worktree thread when nothing on it could be lost. */
export const makeOnDomainEvent =
  <E>(deps: AutoArchiveDeps<E>) =>
  (event: OrchestrationV2DomainEvent) =>
    Effect.gen(function* () {
      if (event.type !== "thread.pull-request-link-updated") return;
      const pullRequest = event.payload.snapshot;
      if (pullRequest?.state !== "merged" || !(yield* deps.enabled)) return;
      // Linking a pull request that merged long ago is history, not a merge to act on.
      // A missing or unreadable merge time cannot show the merge is recent, so it is skipped too.
      const mergedAt = pullRequest.mergedAt ? Date.parse(pullRequest.mergedAt) : Number.NaN;
      if (!Number.isFinite(mergedAt) || (yield* Clock.currentTimeMillis) - mergedAt > DAY_MS)
        return;
      const thread = yield* deps.thread(event.threadId);
      if (
        thread === null ||
        thread.archivedAt !== null ||
        thread.worktreePath === null ||
        thread.branch !== pullRequest.headBranch ||
        !(yield* deps.isManagedWorktree(thread.worktreePath))
      )
        return;
      const keep = (reason: string, runId: RunId | null) =>
        runId === null
          ? Effect.void
          : deps.note(
              thread.id,
              runId,
              `Pull request #${event.payload.number} was merged, but this thread was not archived because ${reason}. Archive it by hand when you are done.`,
            );
      const reason =
        thread.activeRunId !== null
          ? BUSY
          : yield* deps.keepReason(thread.worktreePath, thread.branch);
      if (reason !== null) return yield* keep(reason, thread.latestRunId);
      yield* deps.archive(thread.id).pipe(
        // The orchestrator refuses the archive when a run started during the Git checks.
        Effect.catch((error) =>
          Effect.flatMap(deps.thread(thread.id), (now) =>
            !now || now.activeRunId === null ? Effect.fail(error) : keep(BUSY, now.latestRunId),
          ),
        ),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("auto-archive after merge failed", { threadId: event.threadId, cause }),
      ),
    );

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    const sink = yield* EventSink.EventSinkV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const isManagedWorktree = yield* makeIsManagedWorktreePath;
    const enabled = settings.getSettings.pipe(
      Effect.map((value) => value.cmdeck.autoArchiveMergedWorktrees),
      Effect.orElseSucceed(() => false),
    );
    const onEvent = makeOnDomainEvent({
      enabled,
      thread: engine.getThreadShell,
      isManagedWorktree,
      keepReason: (cwd, branch) =>
        Effect.promise((signal) => worktreeKeepReason(cwd, branch, signal)).pipe(
          Effect.catchCause(() => Effect.succeed("its Git state could not be read")),
        ),
      archive: (threadId) =>
        Effect.flatMap(randomUuidV4, (uuid) => engine.dispatch(archiveCommand(threadId, uuid))),
      note: Effect.fn("WorktreeAutoArchive.note")(function* (threadId, runId, message) {
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: yield* ids.allocate.event({ threadId }),
              type: "turn-item.updated",
              threadId,
              runId,
              occurredAt: now,
              payload: {
                // One notice per run: a repeated merged sync updates it instead of stacking.
                id: ids.derive.runSignalTurnItem({ runId, signal: "auto-archive" }),
                threadId,
                runId,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                // EventSink allocates the real position, after the run's existing items.
                ordinal: 0,
                status: "completed",
                title: "Worktree kept",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "system_notice",
                message,
              },
            },
          ],
        });
        // The handler logs every failure the same way, so one error channel is enough.
      }, Effect.orDie),
    });
    // Subscribed only while the setting is on, so the default adds no fibre on the event stream.
    const changes = yield* settings.subscribeChanges;
    yield* Stream.concat(
      Stream.fromEffect(enabled),
      changes.pipe(Stream.map((value) => value.cmdeck.autoArchiveMergedWorktrees)),
    ).pipe(
      Stream.changes,
      Stream.switchMap((on) => (on ? engine.streamDomainEvents : Stream.empty)),
      Stream.runForEach(onEvent),
      Effect.catchCause((cause) =>
        Effect.logWarning("auto-archive after merge stopped", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
  // Memoized by reference, so these are the orchestration runtime's own instances.
).pipe(Layer.provide(Layer.merge(RuntimeLayer.layerEventSink, IdAllocator.layer)));
