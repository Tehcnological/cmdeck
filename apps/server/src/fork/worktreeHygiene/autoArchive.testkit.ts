import { EventId, type OrchestrationV2DomainEvent, RunId, ThreadId } from "@t3tools/contracts";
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

export function harness(options: { enabled: boolean; keep: string | null; activeRunId?: RunId }) {
  const calls: string[] = [];
  const deps: AutoArchiveDeps<never> = {
    enabled: Effect.succeed(options.enabled),
    thread: () =>
      Effect.sync(() => {
        calls.push("thread");
        return {
          id: threadId,
          archivedAt: null,
          worktreePath: "/worktrees/r/feat",
          branch: "feat",
          activeRunId: options.activeRunId ?? null,
          latestRunId: runId,
        };
      }),
    isManagedWorktree: () => Effect.succeed(true),
    keepReason: () => Effect.sync(() => (calls.push("git"), options.keep)),
    archive: () => Effect.sync(() => void calls.push("archive")),
    note: (_thread, _run, message) => Effect.sync(() => void calls.push(`note: ${message}`)),
  };
  return { calls, onEvent: makeOnDomainEvent(deps) };
}

export const recent = "1970-01-01T00:00:00.000Z";
