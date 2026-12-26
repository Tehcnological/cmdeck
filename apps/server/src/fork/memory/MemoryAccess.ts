import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MemoryScope, MemoryTargetScope, ThreadMemoryMode } from "@t3tools/contracts/fork";

/** What a thread may see: its own scopes and its memory mode. */
export interface MemoryThreadContext {
  readonly threadId: ThreadId;
  readonly projectId: string | null;
  /** The repository's grouping key, shared by every worktree and clone of it. */
  readonly repoKey: string | null;
  /** Set for a live bot's own thread; its `bot:<id>` memory is visible nowhere else. */
  readonly botId: string | null;
  readonly mode: ThreadMemoryMode;
  /** A person forgot what this thread (or a thread it forked from) taught: it saves nothing. */
  readonly learningBlocked: boolean;
}

/** A thread whose context could not be read gets no memory at all. */
export const restrictedContext = (threadId: ThreadId): MemoryThreadContext => ({
  threadId,
  projectId: null,
  repoKey: null,
  botId: null,
  mode: "temporary",
  learningBlocked: false,
});

const scopesOf = (context: MemoryThreadContext): ReadonlyArray<MemoryScope> => [
  "global",
  `thread:${context.threadId}`,
  ...(context.projectId === null ? [] : [`project:${context.projectId}`]),
  ...(context.repoKey === null ? [] : [`repo:${context.repoKey}`]),
  ...(context.botId === null ? [] : [`bot:${context.botId}`]),
];

/**
 * The one access check every memory reader and writer goes through. Incognito reads but never
 * writes; temporary does neither; a blocked thread reads but never writes; a scope outside the
 * thread's own is never touched.
 */
export const allows = (
  context: MemoryThreadContext,
  access: "read" | "write",
  scope?: MemoryScope,
): boolean => {
  const modeAllows =
    access === "read"
      ? context.mode !== "temporary"
      : context.mode === "persistent" && !context.learningBlocked;
  return modeAllows && (scope === undefined || scopesOf(context).includes(scope));
};

/** The scopes a thread may read, or none. Queries filter on exactly these. */
export const readableScopes = (context: MemoryThreadContext): ReadonlyArray<MemoryScope> =>
  allows(context, "read") ? scopesOf(context) : [];

/** The scope a write aimed at "this project" (or repo, thread, everything) means for the thread. */
export const targetScope = (
  context: MemoryThreadContext,
  target: MemoryTargetScope,
): MemoryScope | undefined => {
  switch (target) {
    case "global":
      return "global";
    case "thread":
      return `thread:${context.threadId}`;
    case "project":
      return context.projectId === null ? undefined : `project:${context.projectId}`;
    case "repo":
      return context.repoKey === null ? undefined : `repo:${context.repoKey}`;
  }
};
