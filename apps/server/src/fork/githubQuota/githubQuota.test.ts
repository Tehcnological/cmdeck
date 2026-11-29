import { assert, it } from "@effect/vitest";
import { IssueTrackerKind, ProjectId } from "@t3tools/contracts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as IssueService from "../../issue/IssueService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import * as WorkflowForge from "../../workflows/WorkflowForge.ts";
import { asAgentCall, asBackgroundRead } from "./githubQuota.ts";

// A fake client in the reserve (499 of 5,000 left), admitting requests the way GitHubQuota does.
const fakeGitHubRead = Effect.gen(function* () {
  const interactive = yield* SourceControlRateLimit.Interactive;
  return interactive || 499 >= 5_000 * 0.1 ? ("sent" as const) : ("held" as const);
});

it.effect("an agent's tool call spends the reserve that background polls leave alone", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* fakeGitHubRead, "held");
    assert.strictEqual(yield* asAgentCall(fakeGitHubRead), "sent");
    assert.strictEqual(yield* asAgentCall(asBackgroundRead(fakeGitHubRead)), "held");
  }),
);

it.effect("workflow reads stay background polls in a run an agent started; writes do not", () => {
  const seen: Array<string> = [];
  const record = (call: string) =>
    SourceControlRateLimit.Interactive.pipe(
      Effect.map((interactive) => void seen.push(`${call}:${interactive}`)),
    );
  const projectId = ProjectId.make("project-1");
  const forge = WorkflowForge.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(IssueService.IssueService)({
          list: () => record("issues.list").pipe(Effect.as({ entries: [], errors: [] } as never)),
          detail: () =>
            record("issues.read").pipe(Effect.as({ state: { category: "open" } } as never)),
          comment: () => record("issues.comment"),
        }),
        Layer.mock(PullRequestService.PullRequestService)({
          list: () =>
            record("pullRequests.list").pipe(Effect.as({ entries: [], errors: [] } as never)),
          detail: () => record("pullRequests.read").pipe(Effect.as({} as never)),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getByWorkspaceRoot: () => Effect.succeedSome({ id: projectId } as never),
        }),
      ),
    ),
  );
  const issue = {
    projectId,
    tracker: IssueTrackerKind.make("github"),
    host: "github.com",
    scope: "me/app",
    key: "3",
  };
  return Effect.gen(function* () {
    const { issues, pullRequests } = yield* WorkflowForge.WorkflowForge;
    yield* asAgentCall(
      Effect.all([
        issues.list({ project: "/home/me/app" }),
        issues.read(issue),
        pullRequests.list({ project: "/home/me/app" }),
        pullRequests.read({ projectId, host: "github.com", repository: "me/app", number: 7 }),
        issues.comment(issue, "Looking at it."),
      ]),
    );
    assert.deepStrictEqual(seen, [
      "issues.list:false",
      "issues.read:false",
      "pullRequests.list:false",
      "pullRequests.read:false",
      "issues.comment:true",
    ]);
  }).pipe(Effect.provide(forge));
});
