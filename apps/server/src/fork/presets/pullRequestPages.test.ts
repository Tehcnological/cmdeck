import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestListInput } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as IssueService from "../../issue/IssueService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import * as WorkflowForge from "../../workflows/WorkflowForge.ts";

const projectId = ProjectId.make("project-1");
const row = (number: number) => ({
  projectId,
  url: `https://github.com/me/app/pull/${number}`,
  number,
  updatedAt: `2026-01-01T00:00:${String(60 - number).padStart(2, "0")}Z`,
});

/** A host that hands out two rows a page, newest first, with a cursor while more are left. */
const pagedForge = (total: number, asked: Array<PullRequestListInput>) => {
  const rows = Array.from({ length: total }, (_, index) => row(index + 1));
  return WorkflowForge.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(IssueService.IssueService)({}),
        Layer.mock(PullRequestService.PullRequestService)({
          pollsChecks: () => false,
          list: (input) =>
            Effect.sync(() => {
              asked.push(input);
              const start = Number(input.cursors?.["me/app"] ?? 0);
              const end = Math.min(start + Math.min(2, input.limit ?? 2), rows.length);
              return {
                viewers: {},
                providers: [],
                entries: rows.slice(start, end),
                errors: [],
                truncated: end < rows.length,
                nextCursors: end < rows.length ? { "me/app": String(end) } : {},
              } as never;
            }),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getByWorkspaceRoot: () => Effect.succeedSome({ id: projectId } as never),
        }),
      ),
    ),
  );
};

it.effect("a workflow's pull request listing follows the host's pages up to its limit", () =>
  Effect.gen(function* () {
    const asked: Array<PullRequestListInput> = [];
    const listed = yield* Effect.gen(function* () {
      const { pullRequests } = yield* WorkflowForge.WorkflowForge;
      return {
        all: yield* pullRequests.list({ project: "/home/me/app", limit: 50 }),
        three: yield* pullRequests.list({ project: "/home/me/app", limit: 3 }),
        unbounded: yield* pullRequests.list({ project: "/home/me/app" }),
      };
    }).pipe(Effect.provide(pagedForge(5, asked)));
    assert.deepStrictEqual(
      listed.all.map((entry) => entry.number),
      [1, 2, 3, 4, 5],
    );
    assert.deepStrictEqual(
      listed.three.map((entry) => entry.number),
      [1, 2, 3],
    );
    // Without a limit, one page as before.
    assert.deepStrictEqual(
      listed.unbounded.map((entry) => entry.number),
      [1, 2],
    );
    // Each later page asks only for what is still missing, from where the last one stopped.
    assert.deepStrictEqual(
      asked.slice(3, 5).map((input) => [input.limit, input.cursors]),
      [
        [3, undefined],
        [1, { "me/app": "2" }],
      ],
    );
  }),
);
