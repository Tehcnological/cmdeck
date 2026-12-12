// oxlint-disable effecttsgo/node-builtin-import -- fixtures write fake compilers and hear a grandchild exit.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { CommandResolutionCache } from "@t3tools/shared/shell";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../../processRunner.ts";
import { layerLatexTest } from "./latex.testkit.ts";
import { detectCompiler, escapingLinks, LatexCompiler, runPass } from "./LatexCompiler.ts";

const tempDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cmdeck-latex-test-"));
/** An empty executable that PATH lookup finds on every OS: bare for POSIX, `.cmd` for Windows. */
const fakeCompiler = (dir: string, name: string) => {
  for (const file of [name, `${name}.cmd`]) {
    NodeFS.writeFileSync(NodePath.join(dir, file), "", { mode: 0o755 });
  }
};

describe("detectCompiler", () => {
  const detectOn = (dir: string) =>
    detectCompiler.pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          // A fresh cache, as the server's own one forgets a miss after 30 seconds.
          Layer.succeed(CommandResolutionCache, new Map()),
          Layer.succeed(HostProcess.Environment, { PATH: dir, PATHEXT: ".CMD" }),
        ),
      ),
    );

  it.effect("finds none on an empty PATH, which hides the action", () =>
    Effect.gen(function* () {
      expect(yield* detectOn(tempDir())).toBeNull();
    }),
  );

  it.effect("falls back to pdflatex, and prefers tectonic when both are installed", () =>
    Effect.gen(function* () {
      const dir = tempDir();
      fakeCompiler(dir, "pdflatex");
      expect((yield* detectOn(dir))?.name).toBe("pdflatex");
      fakeCompiler(dir, "tectonic");
      expect((yield* detectOn(dir))?.name).toBe("tectonic");
    }),
  );
});

describe("runPass", () => {
  // A fake compiler that starts a grandchild and hangs: the timeout must end both. The grandchild
  // holds a socket open, so its exit is an event the test waits on.
  it.live("kills the whole process tree when a pass outlives its timeout", () =>
    Effect.gen(function* () {
      let grandchildGone!: () => void;
      const gone = new Promise<void>((resolve) => (grandchildGone = resolve));
      const server = NodeNet.createServer((socket) => {
        socket.on("error", () => {});
        socket.on("close", () => grandchildGone());
      });
      yield* Effect.promise(
        () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
      );
      const { port } = server.address() as NodeNet.AddressInfo;
      const grandchild = `require('node:net').connect(${port}, '127.0.0.1'); setInterval(() => {}, 1000);`;
      const script = [
        `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'ignore' });`,
        "setInterval(() => {}, 1000);",
      ].join(";");
      const result = yield* runPass({
        command: process.execPath,
        args: ["-e", script],
        cwd: process.cwd(),
        env: {},
        timeoutSeconds: 2,
      }).pipe(Effect.provide(Layer.provideMerge(ProcessRunner.layer, NodeServices.layer)));
      expect(result).toMatchObject({ code: null, timedOut: true });
      yield* Effect.promise(() => gone);
      server.close();
    }),
  );
});

describe("escapingLinks", () => {
  const scan = (root: string, realRoot: string) =>
    Effect.flatMap(Path.Path, (path) =>
      Effect.promise(() => escapingLinks(root, realRoot, path)),
    ).pipe(Effect.provide(NodeServices.layer));

  it.effect("finds nothing in a plain folder", () =>
    Effect.gen(function* () {
      const root = NodeFS.realpathSync(tempDir());
      NodeFS.mkdirSync(NodePath.join(root, "chapters"));
      NodeFS.writeFileSync(NodePath.join(root, "chapters", "one.tex"), "");
      expect(yield* scan(root, root)).toEqual({ links: [], complete: true });
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "reports links that leave the workspace and keeps links inside it",
    () =>
      Effect.gen(function* () {
        const root = NodeFS.realpathSync(tempDir());
        const outside = NodeFS.realpathSync(tempDir());
        NodeFS.writeFileSync(NodePath.join(root, "inside.tex"), "");
        NodeFS.symlinkSync(NodePath.join(root, "inside.tex"), NodePath.join(root, "alias.tex"));
        NodeFS.symlinkSync(outside, NodePath.join(root, "secrets"), "dir");
        NodeFS.symlinkSync(NodePath.join(root, "gone"), NodePath.join(root, "dangling"));
        const result = yield* scan(root, root);
        expect(result.complete).toBe(true);
        expect([...result.links].toSorted()).toEqual(["dangling", "secrets"]);
      }),
  );
});

describe("compile", () => {
  // Plays the compiler: writes the PDF into the --outdir it was given, or fails with a log.
  const fakeRunner = (outcome: "builds" | "fails", calls: Array<ProcessRunner.ProcessRunInput>) =>
    ProcessRunner.ProcessRunner.of({
      run: (input) =>
        Effect.sync(() => {
          calls.push(input);
          const outDir = input.args[input.args.indexOf("--outdir") + 1]!;
          if (outcome === "builds")
            NodeFS.writeFileSync(NodePath.join(outDir, "main.pdf"), "%PDF-1.7");
          return {
            stdout: outcome === "builds" ? "" : "error: main.tex:3: Undefined control sequence\n",
            stderr: "",
            code: (outcome === "builds" ? 0 : 1) as never,
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          };
        }),
    });
  const workspace = () => {
    const root = NodeFS.realpathSync(tempDir());
    NodeFS.mkdirSync(NodePath.join(root, "paper"));
    NodeFS.writeFileSync(NodePath.join(root, "paper", "main.tex"), "\\documentclass{article}");
    const bin = tempDir();
    fakeCompiler(bin, "tectonic");
    return { root, bin };
  };

  it.effect("writes the PDF beside the source, with shell escape off and TeX confined", () =>
    Effect.gen(function* () {
      const { root, bin } = workspace();
      const calls: Array<ProcessRunner.ProcessRunInput> = [];
      const result = yield* Effect.flatMap(LatexCompiler, (latex) =>
        latex.compile({ cwd: root, relativePath: "paper/main.tex" }),
      ).pipe(Effect.provide(layerLatexTest(fakeRunner("builds", calls), bin)));
      expect(result).toMatchObject({ ok: true, compiler: "tectonic", pdfPath: "paper/main.pdf" });
      expect(NodeFS.readFileSync(NodePath.join(root, "paper", "main.pdf"), "utf8")).toBe(
        "%PDF-1.7",
      );
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ cwd: NodePath.join(root, "paper") });
      expect(calls[0]!.args).toEqual(expect.arrayContaining(["--untrusted", "--only-cached"]));
      expect(calls[0]!.env).toMatchObject({ openout_any: "p", openin_any: "p" });
      // Build files stay out of the workspace.
      expect(NodeFS.readdirSync(NodePath.join(root, "paper")).toSorted()).toEqual([
        "main.pdf",
        "main.tex",
      ]);
    }),
  );

  it.effect("returns the parsed errors and writes no PDF when the build fails", () =>
    Effect.gen(function* () {
      const { root, bin } = workspace();
      const result = yield* Effect.flatMap(LatexCompiler, (latex) =>
        latex.compile({ cwd: root, relativePath: "paper/main.tex" }),
      ).pipe(Effect.provide(layerLatexTest(fakeRunner("fails", []), bin)));
      expect(result).toMatchObject({
        ok: false,
        pdfPath: null,
        diagnostics: [
          { level: "error", message: "Undefined control sequence", line: 3, file: "main.tex" },
        ],
      });
      expect(NodeFS.existsSync(NodePath.join(root, "paper", "main.pdf"))).toBe(false);
    }),
  );

  // Plays pdflatex: the PDF on every pass, and each pass's output from `outputs` in turn.
  const pdflatexRunner = (outputs: ReadonlyArray<string>, calls: Array<unknown>) =>
    ProcessRunner.ProcessRunner.of({
      run: (input) =>
        Effect.sync(() => {
          const outDir = input.args[input.args.indexOf("-output-directory") + 1]!;
          NodeFS.writeFileSync(NodePath.join(outDir, "main.pdf"), "%PDF-1.7");
          const stdout = outputs[Math.min(calls.length, outputs.length - 1)]!;
          calls.push(input);
          return {
            stdout,
            stderr: "",
            code: 0 as never,
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          };
        }),
    });

  it.effect("reruns pdflatex until a new table of contents and its page shifts settle", () =>
    Effect.gen(function* () {
      const { root } = workspace();
      const bin = tempDir();
      fakeCompiler(bin, "pdflatex");
      const calls: Array<unknown> = [];
      const runner = pdflatexRunner(
        [
          "No file main.toc.\nOutput written on main.pdf (3 pages).",
          "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.",
          "Output written on main.pdf (4 pages).",
        ],
        calls,
      );
      const result = yield* Effect.flatMap(LatexCompiler, (latex) =>
        latex.compile({ cwd: root, relativePath: "paper/main.tex" }),
      ).pipe(Effect.provide(layerLatexTest(runner, bin)));
      expect(result.ok).toBe(true);
      expect(calls).toHaveLength(3);
    }),
  );

  it.effect("stops rerunning a document that asks for a rerun every time", () =>
    Effect.gen(function* () {
      const { root } = workspace();
      const bin = tempDir();
      fakeCompiler(bin, "pdflatex");
      const calls: Array<unknown> = [];
      const runner = pdflatexRunner(["Label(s) may have changed. Rerun"], calls);
      const result = yield* Effect.flatMap(LatexCompiler, (latex) =>
        latex.compile({ cwd: root, relativePath: "paper/main.tex" }),
      ).pipe(Effect.provide(layerLatexTest(runner, bin)));
      expect(result.ok).toBe(true);
      expect(calls).toHaveLength(4);
    }),
  );

  it.effect("reads late errors from the log's tail when the output was cut short", () =>
    Effect.gen(function* () {
      const { root, bin } = workspace();
      const runner = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.sync(() => {
            expect(input.args).toContain("--keep-logs");
            const outDir = input.args[input.args.indexOf("--outdir") + 1]!;
            const filler = "Overfull \\hbox (1.0pt too wide) in paragraph\n".repeat(5_000);
            NodeFS.writeFileSync(
              NodePath.join(outDir, "main.log"),
              `${filler}./main.tex:9000: Undefined control sequence.\n`,
            );
            return {
              stdout: filler.slice(0, 100_000),
              stderr: "",
              code: 1 as never,
              timedOut: false,
              stdoutTruncated: true,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            };
          }),
      });
      const result = yield* Effect.flatMap(LatexCompiler, (latex) =>
        latex.compile({ cwd: root, relativePath: "paper/main.tex" }),
      ).pipe(Effect.provide(layerLatexTest(runner, bin)));
      expect(result.ok).toBe(false);
      expect(result.log.length).toBeLessThanOrEqual(20_000);
      expect(result.diagnostics).toContainEqual({
        level: "error",
        message: "Undefined control sequence.",
        line: 9000,
        file: "./main.tex",
      });
    }),
  );

  it.effect("refuses anything but a .tex file before running a compiler", () =>
    Effect.gen(function* () {
      const { root, bin } = workspace();
      const calls: Array<ProcessRunner.ProcessRunInput> = [];
      const error = yield* Effect.flip(
        Effect.flatMap(LatexCompiler, (latex) =>
          latex.compile({ cwd: root, relativePath: "paper/notes.md" }),
        ),
      ).pipe(Effect.provide(layerLatexTest(fakeRunner("builds", calls), bin)));
      expect(error.detail).toContain(".tex");
      expect(calls).toEqual([]);
    }),
  );
});
