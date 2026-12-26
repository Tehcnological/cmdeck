import { EventId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { type AutoArchiveDeps, makeOnDomainEvent } from "./autoArchive.ts";

const threadId = ThreadId.make("thread-1");
export const runId = RunId.make("run-1");

export const mergedEvent = (
  mergedAt: string | null,
  headBranch = "feat",
): OrchestrationV2DomainEvent => ({
  id: EventId.make("event-1"),
  type: "thread.pull-request-link-updated",
  threadId,
  occurredAt: DateTime.makeUnsafe(0),
  payload: {
    host: "github.com",
    repository: "o/r",
    number: 7,
    url: "https://github.com/o/r/pull/7",
    source: "created",
    linkedAt: "1970-01-01T00:00:00.000Z",
    stack: null,
    snapshot: {
      state: "merged",
      title: "t",
      headBranch,
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "1970-01-01T00:00:00.000Z",
      mergedAt,
    },
  },
});

const lateRunId = RunId.make("run-2");

export function harness(options: {
  enabled: boolean;
  keep: string | null;
  activeRunId?: RunId;
  /** A run starts while the Git state is read, so the orchestrator refuses the archive. */
  runStartsDuringChecks?: boolean;
}) {
  const calls: string[] = [];
  let lateRun = false;
  const deps: AutoArchiveDeps<string> = {
    enabled: Effect.succeed(options.enabled),
    thread: () =>
      Effect.sync(() => {
        calls.push("thread");
        return {
          id: threadId,
          archivedAt: null,
          worktreePath: "/worktrees/r/feat",
          branch: "feat",
          activeRunId: lateRun ? lateRunId : (options.activeRunId ?? null),
          latestRunId: lateRun ? lateRunId : runId,
        };
      }),
    isManagedWorktree: () => Effect.succeed(true),
    keepReason: () =>
      Effect.sync(() => {
        calls.push("git");
        lateRun = options.runStartsDuringChecks === true;
        return options.keep;
      }),
    archive: () =>
      lateRun
        ? Effect.fail("Thread thread-1 has work in progress, so it was not archived.")
        : Effect.sync(() => void calls.push("archive")),
    note: (_thread, _run, message) => Effect.sync(() => void calls.push(`note: ${message}`)),
  };
  return { calls, onEvent: makeOnDomainEvent(deps) };
}

export const recent = "1970-01-01T00:00:00.000Z";
