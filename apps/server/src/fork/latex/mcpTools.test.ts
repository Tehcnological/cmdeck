import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LatexCompileInput } from "@t3tools/contracts/fork";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { LatexCompiler } from "./LatexCompiler.ts";
import { toolkit as LatexToolkit, layer as latexToolLayer } from "./mcpTools.ts";

const fullAccessThread = ThreadId.make("thread:full-access");
const autoThread = ThreadId.make("thread:auto");
const autoAcceptEditsThread = ThreadId.make("thread:auto-accept-edits");
const approvalThread = ThreadId.make("thread:approval-required");
const planThread = ThreadId.make("thread:plan");
const shellOf = (threadId: ThreadId) => ({
  ...liveThreadShell(threadId, {
    runtimeMode:
      threadId === fullAccessThread
        ? "full-access"
        : threadId === autoAcceptEditsThread
          ? "auto-accept-edits"
          : threadId === approvalThread
            ? "approval-required"
            : "auto",
  }),
  interactionMode: threadId === planThread ? ("plan" as const) : ("default" as const),
  worktreePath: `/work/${threadId}`,
});

const compiled: Array<LatexCompileInput> = [];

const layer = McpHttpServer.toolkitRegistration(LatexToolkit, latexToolLayer).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shellOf(threadId)),
      getThreadRecords: (threadId) => Effect.succeed(idleThreadProjection(shellOf(threadId))),
    }),
  ),
  Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
  Layer.provide(
    Layer.succeed(LatexCompiler, {
      status: Effect.succeed({ compiler: "tectonic" as const }),
      compile: (input) =>
        Effect.sync(() => {
          compiled.push(input);
          return {
            ok: true,
            compiler: "tectonic",
            pdfPath: "paper.pdf",
            diagnostics: [],
            log: "",
            timedOut: false,
          };
        }),
    }),
  ),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "latex-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "latex-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const callAs = (caller: ThreadId, args: Record<string, unknown>) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "latex_compile", arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment-latex-test"),
      requestNamespace: "provider-session-latex-test",
      thread: {
        threadId: caller,
        providerSessionId: "provider-session-latex-test",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
      issuedAt: 1,
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

it.layer(layer)((it) => {
  it.effect("compiles in the caller's own workspace when the caller has full-access", () =>
    Effect.gen(function* () {
      compiled.length = 0;
      const result = yield* callAs(fullAccessThread, { path: "paper.tex" });
      expect(result.isError).toBeFalsy();
      expect(compiled).toEqual([
        {
          cwd: `/work/${fullAccessThread}`,
          relativePath: "paper.tex",
          threadId: fullAccessThread,
        },
      ]);
    }),
  );

  it.effect.each([
    [approvalThread, "asks before every change"],
    [autoAcceptEditsThread, "full-access"],
    [autoThread, "full-access"],
    [planThread, "plan mode"],
  ] as const)(
    "refuses %s, whose modes may not run host LaTeX compilation unasked",
    ([caller, reason]) =>
      Effect.gen(function* () {
        compiled.length = 0;
        const result = yield* callAs(caller, { path: "paper.tex" });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain(reason);
        expect(compiled).toEqual([]);
      }),
  );
});
