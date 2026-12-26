// WI-4.11: a workflow reads a pull request's comments once, so the Code Review preset can skip
// findings an earlier run already posted (their markers are in those comments).
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";

import type * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import { asBackgroundRead } from "../githubQuota/githubQuota.ts";

/** One comment on a pull request as a workflow sees it: who wrote it and its text. */
export interface PullRequestCommentBody {
  readonly author: string | null;
  readonly body: string;
}

export type ReadComments<Address, E> = (
  address: Address,
) => Effect.Effect<ReadonlyArray<PullRequestCommentBody>, E>;

/**
 * `pullRequests.comments` for workflows: every comment the host lists in one activity read, review
 * and overview thread comments included. A host that cuts long lists cuts this one too.
 */
export const pullRequestComments =
  <Address, E>(
    service: PullRequestService.PullRequestService["Service"],
    refOf: (address: Address) => Effect.Effect<PullRequestRef, E>,
    failed: (what: string) => (cause: unknown) => E,
  ): ReadComments<Address, E> =>
  (address) =>
    Effect.gen(function* () {
      const activity = yield* service
        .activity(yield* refOf(address))
        .pipe(
          asBackgroundRead,
          Effect.mapError(failed("Could not read the pull request's comments")),
        );
      return [
        ...activity.comments,
        ...[...activity.reviewThreads, ...(activity.overviewThreads ?? [])].flatMap(
          (thread) => thread.comments,
        ),
      ].map((comment) => ({ author: comment.author?.login ?? null, body: comment.body }));
    }).pipe(Effect.withSpan("WorkflowForge.pullRequests.comments"));
