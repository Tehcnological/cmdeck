// A workflow's pull request listing reads as many of the host's pages as its limit needs, so the
// Code Review sweep sees every open pull request, not only the first page.
import type { PullRequestListCursors, PullRequestListResult } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";

// A host whose cursor stops advancing cannot keep one listing going for good.
const MAX_PAGES = 20;

export interface PullRequestPage {
  readonly limit?: number;
  readonly cursors?: PullRequestListCursors;
}

/** Up to `limit` rows, newest first, across the host's pages. One page when there is no limit. */
export const followPullRequestPages = Effect.fn("WorkflowForge.pullRequests.pages")(function* <E>(
  limit: number | undefined,
  read: (page: PullRequestPage) => Effect.Effect<PullRequestListResult, E>,
) {
  if (limit === undefined) return yield* read({});
  let result = yield* read({ limit });
  let pages = 1;
  while (
    pages < MAX_PAGES &&
    result.entries.length < limit &&
    Object.keys(result.nextCursors).length > 0
  ) {
    const next = yield* read({ limit: limit - result.entries.length, cursors: result.nextCursors });
    pages++;
    result = {
      ...next,
      entries: [...result.entries, ...next.entries],
      errors: [...result.errors, ...next.errors],
    };
  }
  // Pages of several repositories interleave by time, so the joined rows are sorted again.
  return {
    ...result,
    entries: result.entries.toSorted((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    ),
  };
});
