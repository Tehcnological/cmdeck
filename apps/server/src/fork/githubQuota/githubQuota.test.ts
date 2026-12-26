import { assert, expect, it } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";

import * as IssueService from "../../issue/IssueService.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as WorkflowForge from "../../workflows/WorkflowForge.ts";
import { asAgentCall } from "./githubQuota.ts";

// Through the real MCP HTTP transport: a tool handler runs as an interactive GitHub call, the one
// the reserve is kept for. Quota arithmetic itself is covered by GitHubQuota.test.ts.
it.effect("an MCP tool call runs as an interactive call that may spend the reserve", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const token = "providerTokenWithoutDots";
      const scope: McpInvocationContext.McpInvocationScope = {
        environmentId: EnvironmentId.make("environment-quota-test"),
        requestNamespace: "provider-session",
        thread: {
          threadId: ThreadId.make("thread-provider"),
          providerSessionId: "provider-session",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      const ProbeToolkit = Toolkit.make(
        Tool.make("quota_probe", {
          description: "Reports whether this call counts as interactive.",
          success: Schema.Struct({ interactive: Schema.Boolean }),
        }),
      );
      const layerServer = McpHttpServer.layerMcpTransport(
        McpHttpServer.toolkitRegistration(
          ProbeToolkit,
          McpToolAccess.toLayer(ProbeToolkit, {
            quota_probe: McpToolAccess.reads(() =>
              SourceControlRateLimit.Interactive.pipe(
                Effect.map((interactive) => ({ interactive })),
              ),
            ),
          }),
        ),
      ).pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(
          Layer.mock(McpSessionRegistry.McpSessionRegistry)({
            resolve: (presented) =>
              Effect.succeed(
                presented === token
                  ? (scope as McpInvocationContext.McpThreadInvocationScope)
                  : undefined,
              ),
          }),
        ),
      );
      yield* HttpRouter.serve(layerServer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
      );
      const result = yield* httpClient
        .post("/mcp", {
          headers: {
            accept: "application/json, text/event-stream",
            "mcp-method": "tools/call",
            "mcp-name": "quota_probe",
            "mcp-protocol-version": "2026-07-28",
          },
          body: HttpBody.text(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: {
                name: "quota_probe",
                arguments: {},
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {},
                  "io.modelcontextprotocol/clientInfo": { name: "mcp-test", version: "1.0.0" },
                },
              },
            }),
            "application/json",
          ),
        })
        .pipe(
          Effect.flatMap((response) => response.json),
          Effect.map((body) => (body as { readonly result: Record<string, unknown> }).result),
        );
      expect(result).toMatchObject({ structuredContent: { interactive: true } });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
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
            record("pullRequests.list").pipe(
              Effect.as({ entries: [], errors: [], providers: [], nextCursors: {} } as never),
            ),
          detail: () => record("pullRequests.read").pipe(Effect.as({} as never)),
          pollsChecks: () => false,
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
