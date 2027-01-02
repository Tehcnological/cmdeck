import { LatexCompileResult } from "@t3tools/contracts/fork";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { threadWorkspaceRoot } from "../../project/threadWorkspaceRoot.ts";
import { LatexCompiler } from "./LatexCompiler.ts";

const LatexCompileTool = Tool.make("latex_compile", {
  description:
    "Compile a .tex file in your workspace to a PDF beside it, and get its errors as file:line: message. Runs tectonic (offline, cached packages only) or pdflatex with shell escape off and a time limit.",
  parameters: Schema.Struct({
    path: Schema.String.annotate({ description: "The .tex file, relative to your workspace." }),
  }),
  success: LatexCompileResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
  ],
})
  .annotate(Tool.Title, "Compile LaTeX to PDF")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const toolkit = Toolkit.make(LatexCompileTool);

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

// Acts only in the caller's own workspace, so no other thread's modes are reached. Compiling runs
// host TeX binaries (and tectonic ignores openin_any, so a document can read arbitrary host files
// readable by the server user), so only live full-access threads may compile on the host.
export const layer = McpToolAccess.toLayer(
  toolkit,
  Effect.gen(function* () {
    const latex = yield* Effect.serviceOption(LatexCompiler);
    return {
      latex_compile: McpToolAccess.actsAsCaller(({ path }) =>
        Effect.gen(function* () {
          if (Option.isNone(latex)) return yield* denied("LaTeX compile is not available here.");
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "LaTeX compile");
          const threads = yield* ThreadManagementService.ThreadManagementService;
          const shell = yield* threads
            .getThreadShell(thread.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (shell === null) return yield* denied("The calling thread was not found.");
          if (shell.interactionMode === "plan") {
            return yield* denied("This thread is in plan mode, so it cannot write the PDF.");
          }
          if (shell.runtimeMode === "approval-required") {
            return yield* denied(
              "This thread asks before every change, and compiling writes a PDF without asking. Ask the user to compile it from the file view.",
            );
          }
          if (shell.runtimeMode !== "full-access") {
            return yield* denied(
              "Compiling LaTeX on the host requires full-access mode. Ask the user to compile it from the file view or switch to full-access.",
            );
          }
          const cwd = yield* threadWorkspaceRoot(thread.threadId);
          if (cwd === undefined) return yield* denied("This thread has no workspace folder.");
          return yield* latex.value
            .compile({ cwd, relativePath: path, threadId: thread.threadId })
            .pipe(
              Effect.mapError(
                (error) =>
                  new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail }),
              ),
            );
        }),
      ),
    } satisfies McpToolAccess.Handlers<typeof toolkit.tools>;
  }),
);

export const register = (registration: typeof toolkitRegistration) => registration(toolkit, layer);
