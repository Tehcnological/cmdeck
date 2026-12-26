// oxlint-disable effecttsgo/node-builtin-import -- the symlink walk and the no-follow PDF write need lstat and O_NOFOLLOW.
// Fork-only. Compiles a `.tex` file in a workspace to a PDF beside it (WI-3.08).
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type LatexCompileInput,
  type LatexCompileResult,
  LatexError,
  type LatexStatus,
} from "@t3tools/contracts/fork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as KnownWorkspaces from "../../workspace/KnownWorkspaces.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { ContainerSandbox } from "../sandbox/ContainerSandbox.ts";
import {
  asksForRerun,
  BIBTEX_TIMEOUT_SECONDS,
  COMPILE_PASS_TIMEOUT_SECONDS,
  compilerArgs,
  compilerEnv,
  MAX_LOG_CHARS,
  MAX_RERUNS,
  needsBibtex,
  parseLatexLog,
} from "./latexCommand.ts";

/** Entries the symlink walk reads before it gives up and refuses, rather than call a partial scan clean. */
const MAX_SCANNED_ENTRIES = 20_000;
/** Dependency and VCS folders hold no document sources and would use up the walk on any real repo. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([".git", "node_modules"]);

export interface PassResult {
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly output: string;
  /** The runner kept only the start of the output, so its errors at the end are missing. */
  readonly truncated: boolean;
}

export class LatexCompiler extends Context.Service<
  LatexCompiler,
  {
    readonly status: Effect.Effect<LatexStatus>;
    /** A sandboxed `threadId` or project is never compiled on the host. */
    readonly compile: (input: LatexCompileInput) => Effect.Effect<LatexCompileResult, LatexError>;
  }
>()("t3/fork/latex/LatexCompiler") {}

const fail = (detail: string, cause?: unknown) =>
  Effect.fail(new LatexError(cause === undefined ? { detail } : { detail, cause }));

/** Tectonic first, then pdflatex, on the server's PATH. Looked up per call; the shared PATH cache forgets a miss within 30 seconds, so a new install shows without a restart. */
export const detectCompiler = Effect.gen(function* () {
  for (const name of ["tectonic", "pdflatex"] as const) {
    const found = yield* resolveCommandPath(name).pipe(Effect.orElseSucceed(() => null));
    if (found !== null) return { name, command: found };
  }
  return null;
});

/** Runs one pass; a timeout kills the whole process tree (ProcessRunner's scope does) and is a result. */
export const runPass = Effect.fn("LatexCompiler.runPass")(function* (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly timeoutSeconds: number;
}) {
  const runner = yield* ProcessRunner.ProcessRunner;
  return yield* runner
    .run({
      command: input.command,
      args: input.args,
      cwd: input.cwd,
      env: input.env,
      timeout: `${input.timeoutSeconds} seconds`,
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: MAX_LOG_CHARS * 8,
      outputMode: "truncate",
    })
    .pipe(
      Effect.map((output): PassResult => ({
        code: output.code === null ? null : Number(output.code),
        timedOut: output.timedOut,
        output: `${output.stdout}${output.stderr}`,
        truncated: output.stdoutTruncated || output.stderrTruncated,
      })),
      Effect.catch((error) =>
        Effect.succeed<PassResult>({
          code: null,
          timedOut: false,
          output: error.message,
          truncated: false,
        }),
      ),
    );
});

/** The last `maxBytes` of a file, or null when it cannot be read. */
const readTail = (file: string, maxBytes: number) =>
  Effect.promise(async () => {
    const handle = await NodeFSP.open(file, "r").catch(() => null);
    if (handle === null) return null;
    try {
      const { size } = await handle.stat();
      const bytes = new Uint8Array(Math.min(size, maxBytes));
      await handle.read(bytes, 0, bytes.length, size - bytes.length);
      return new TextDecoder().decode(bytes);
    } catch {
      return null;
    } finally {
      await handle.close();
    }
  });

/**
 * Links under `root` whose target leaves `realRoot`, or cannot be resolved. A link inside the
 * workspace is fine: TeX's reads stay in it and its writes go to a temporary folder. `complete` is
 * false when the walk ran out of budget, which the caller must treat as a refusal, not as clean.
 */
export async function escapingLinks(
  root: string,
  realRoot: string,
  path: Path.Path,
): Promise<{ readonly links: Array<string>; readonly complete: boolean }> {
  const links: Array<string> = [];
  const stack = [root];
  let seen = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = await NodeFSP.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      seen += 1;
      if (seen > MAX_SCANNED_ENTRIES) return { links, complete: false };
      const full = path.join(current, entry.name);
      // Node reports a Windows junction as a symbolic link too, so it is never descended.
      if (entry.isSymbolicLink()) {
        const target = await NodeFSP.realpath(full).catch(() => null);
        if (target === null || !KnownWorkspaces.isWithinRoot(path, target, realRoot)) {
          links.push(path.relative(root, full));
        }
        continue;
      }
      if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) stack.push(full);
    }
  }
  return { links, complete: true };
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const sandbox = yield* Effect.serviceOption(ContainerSandbox);
  const services = yield* Effect.context<
    ProcessRunner.ProcessRunner | Effect.Services<ReturnType<typeof resolveCommandPath>>
  >();
  const platform = yield* HostProcess.Platform;

  const findCompiler = detectCompiler.pipe(Effect.provide(services));

  const status = findCompiler.pipe(
    Effect.map((found): LatexStatus => ({ compiler: found?.name ?? null })),
  );

  /** The sandbox's image is not known to hold TeX, so a sandboxed workspace is not compiled at all. */
  const sandboxed = Effect.fn("LatexCompiler.sandboxed")(function* (
    cwd: string,
    threadId: ThreadId | undefined,
  ) {
    if (Option.isNone(sandbox)) return false;
    if (threadId !== undefined && (yield* sandbox.value.isSandboxed(threadId))) return true;
    const modes = yield* sandbox.value.status({}).pipe(Effect.option);
    // An unreadable table must not quietly put a sandboxed project's files on the host.
    if (Option.isNone(modes)) return true;
    const on = new Set(
      modes.value.projects.filter((row) => row.mode === "on").map((row) => row.projectId),
    );
    if (on.size === 0) return false;
    const shells = yield* projects.listShells().pipe(Effect.orElseSucceed(() => []));
    const resolved = path.resolve(cwd);
    return shells.some(
      (project) =>
        on.has(project.id) &&
        KnownWorkspaces.isWithinRoot(path, resolved, path.resolve(project.workspaceRoot)),
    );
  });

  const compile = Effect.fn("LatexCompiler.compile")(function* (input: LatexCompileInput) {
    if (!/\.tex$/i.test(input.relativePath)) return yield* fail("Only .tex files compile to PDF.");
    const found = yield* findCompiler;
    if (found === null) {
      return yield* fail(
        "No LaTeX compiler was found on this server. Install tectonic or a TeX distribution with pdflatex.",
      );
    }
    if (yield* sandboxed(input.cwd, input.threadId)) {
      return yield* fail(
        "This workspace runs in a container, so CMDeck does not compile its files on the host. Compile inside the container from a terminal instead.",
      );
    }
    yield* knownWorkspaces
      .assertContains(input.cwd)
      .pipe(Effect.mapError((error) => new LatexError({ detail: error.message })));
    const target = yield* workspacePaths
      .resolveRelativePathWithinRoot({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      })
      .pipe(Effect.mapError((error) => new LatexError({ detail: error.message })));

    const real = (candidate: string) =>
      fileSystem.realPath(candidate).pipe(Effect.option, Effect.map(Option.getOrNull));
    const realRoot = yield* real(path.resolve(input.cwd));
    const realTex = yield* real(target.absolutePath);
    if (realRoot === null || realTex === null)
      return yield* fail(`${input.relativePath} not found.`);
    if (!KnownWorkspaces.isWithinRoot(path, realTex, realRoot)) {
      return yield* fail(
        `${input.relativePath} links outside the workspace, so it is not compiled.`,
      );
    }
    const texDir = path.dirname(realTex);
    const texName = path.basename(realTex);
    const stem = texName.replace(/\.tex$/i, "");

    const scan = yield* Effect.promise(() => escapingLinks(texDir, realRoot, path));
    if (scan.links.length > 0) {
      return yield* fail(
        `Not compiled: ${scan.links.slice(0, 10).join(", ")} link outside the workspace, and TeX would read through them. Remove the links and try again.`,
      );
    }
    if (!scan.complete) {
      return yield* fail(
        `Not compiled: the folder holds more than ${MAX_SCANNED_ENTRIES} entries, so it could not be checked for links outside the workspace. Move the document to a smaller folder.`,
      );
    }

    return yield* Effect.scoped(
      Effect.gen(function* () {
        // Every compiler-written file lands here, so a link in the workspace is never written through.
        const outDir = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "cmdeck-latex-" })
          .pipe(
            Effect.mapError((cause) => new LatexError({ detail: "No temporary folder.", cause })),
          );
        const env = compilerEnv({
          outDir,
          searchDir: texDir,
          pathSeparator: platform === "win32" ? ";" : ":",
        });
        const pass = (
          command: string,
          args: ReadonlyArray<string>,
          cwd: string,
          timeoutSeconds: number,
        ) => runPass({ command, args, cwd, env, timeoutSeconds }).pipe(Effect.provide(services));
        const args = compilerArgs(found.name, texName, outDir);
        // The runner keeps the start of a long output, but errors come last: append the log's tail.
        const compilePass = pass(found.command, args, texDir, COMPILE_PASS_TIMEOUT_SECONDS).pipe(
          Effect.filterOrElse(
            (run) => !run.truncated,
            (run) =>
              readTail(path.join(outDir, `${stem}.log`), MAX_LOG_CHARS).pipe(
                Effect.map((tail) =>
                  tail === null ? run : { ...run, output: `${run.output}\n${tail}` },
                ),
              ),
          ),
        );
        const result = (
          last: PassResult,
          extra: Partial<LatexCompileResult> = {},
        ): LatexCompileResult => {
          const log = last.output.slice(-MAX_LOG_CHARS);
          return {
            ok: false,
            compiler: found.name,
            pdfPath: null,
            diagnostics: parseLatexLog(log),
            log,
            timedOut: last.timedOut,
            ...extra,
          };
        };

        let last = yield* compilePass;
        if (last.timedOut) return result(last);
        // Tectonic runs bibtex and its own reruns; pdflatex needs them driven.
        if (found.name === "pdflatex" && last.code === 0) {
          const aux = yield* fileSystem
            .readFileString(path.join(outDir, `${stem}.aux`))
            .pipe(Effect.orElseSucceed(() => ""));
          const bibtex = needsBibtex(aux) ? yield* findBibtex(found.command) : null;
          if (bibtex !== null) {
            const bib = yield* pass(bibtex, ["--", stem], outDir, BIBTEX_TIMEOUT_SECONDS);
            // bibtex exits 1 for warnings, routine on a healthy document; 2 and up is fatal.
            if (bib.timedOut || bib.code === null || bib.code >= 2) return result(bib);
            yield* compilePass;
            last = yield* compilePass;
          }
          for (
            let rerun = 0;
            rerun < MAX_RERUNS && last.code === 0 && !last.timedOut && asksForRerun(last.output);
            rerun += 1
          ) {
            last = yield* compilePass;
          }
          if (last.timedOut) return result(last);
        }
        if (last.code !== 0) return result(last);

        const pdf = yield* fileSystem
          .readFile(path.join(outDir, `${stem}.pdf`))
          .pipe(Effect.option, Effect.map(Option.getOrNull));
        if (pdf === null) return result(last);
        const destination = path.join(texDir, `${stem}.pdf`);
        yield* Effect.tryPromise({
          try: async () => {
            const existing = await NodeFSP.lstat(destination).catch(() => null);
            if (existing?.isSymbolicLink()) throw new Error(`${stem}.pdf is a link`);
            // A link swapped in after the check is not followed. Windows lacks O_NOFOLLOW.
            await NodeFSP.writeFile(destination, pdf, {
              flag:
                NodeFS.constants.O_WRONLY |
                NodeFS.constants.O_CREAT |
                NodeFS.constants.O_TRUNC |
                (NodeFS.constants.O_NOFOLLOW ?? 0),
            });
          },
          catch: (cause) =>
            new LatexError({ detail: `Could not write ${stem}.pdf beside the source.`, cause }),
        });
        // From the real root, so a linked .tex reports where its PDF actually landed.
        const pdfPath = path.relative(realRoot, destination).split(path.sep).join("/");
        return result(last, { ok: true, pdfPath });
      }),
    );
  });

  /** bibtex beside the chosen compiler first, so one TeX installation is used throughout. */
  const findBibtex = Effect.fn("LatexCompiler.findBibtex")(function* (compiler: string) {
    const sibling = path.join(
      path.dirname(compiler),
      platform === "win32" ? "bibtex.exe" : "bibtex",
    );
    if (yield* fileSystem.exists(sibling).pipe(Effect.orElseSucceed(() => false))) return sibling;
    return yield* resolveCommandPath("bibtex").pipe(
      Effect.provide(services),
      Effect.orElseSucceed(() => null),
    );
  });

  return LatexCompiler.of({ status, compile });
});

export const layer = Layer.effect(LatexCompiler, make);
