import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type { InferenceServerId, InferenceServerSnapshot } from "@t3tools/contracts/inference";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { CommandResolutionCache } from "@t3tools/shared/shell";

import * as InferenceServerRegistry from "../../inference/InferenceServerRegistry.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { layer } from "./LocalEngineManager.ts";

interface Spawned {
  readonly name: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, unknown>> | undefined;
}

interface Reply {
  readonly output?: string;
  /** Undefined keeps the process running until killed or `release` resolves. */
  readonly exitCode?: number;
  readonly release?: Deferred.Deferred<number>;
  /** Resolved once the reader has consumed all of `output`. */
  readonly drained?: Deferred.Deferred<void>;
}

/** A machine with fake engine binaries: every process start and HTTP request is recorded. */
export const makeWorld = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "local-engines-" });
  for (const name of ["lms", "ollama", "llama-server"]) {
    const file = path.join(dir, platform === "win32" ? `${name}.exe` : name);
    yield* fs.writeFileString(file, "");
    yield* fs.chmod(file, 0o755);
  }
  const spawned: Array<Spawned> = [];
  const killed: Array<string> = [];
  const requests: Array<string> = [];
  const refreshed: Array<InferenceServerId | undefined> = [];
  /** What the registry last saw of each inference server. */
  const snapshots: Array<InferenceServerSnapshot> = [];
  /** URL to body for every endpoint that answers. */
  const serving = new Map<string, string>();
  /** URL to the bearer token it requires; a request without it gets 401. */
  const requiredKeys = new Map<string, string>();
  let reply: (name: string, args: ReadonlyArray<string>) => Reply = () => ({ exitCode: 0 });

  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (!ChildProcess.isStandardCommand(command)) return yield* Effect.die("Unexpected pipeline");
      const name = path.basename(command.command).replace(/\.exe$/i, "");
      const args = command.args.map(String);
      spawned.push({ name, args, env: command.options.env });
      const version = args.includes("--version") || args[0] === "version";
      const answer: Reply = version
        ? { exitCode: 0, output: name === "lms" ? '{"version":"0.3.15"}' : "version: 5123 (abc)" }
        : reply(name, args);
      const exit = answer.release ?? (yield* Deferred.make<number>());
      if (answer.exitCode !== undefined) yield* Deferred.succeed(exit, answer.exitCode);
      const kill = Deferred.succeed(exit, 143).pipe(
        Effect.tap((done) => Effect.sync(() => done && killed.push(name))),
        Effect.asVoid,
      );
      yield* Effect.addFinalizer(() => kill);
      const bytes = new TextEncoder().encode(answer.output ?? "");
      const drained = answer.drained;
      const output = () =>
        drained === undefined
          ? Stream.make(bytes)
          : Stream.make(bytes).pipe(Stream.onEnd(Deferred.succeed(drained, undefined)));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(4242),
        exitCode: Deferred.await(exit).pipe(Effect.map(ChildProcessSpawner.ExitCode)),
        exitStatus: Deferred.await(exit).pipe(
          Effect.map((code) => ({
            _tag: "Exited" as const,
            code: ChildProcessSpawner.ExitCode(code),
          })),
        ),
        isRunning: Effect.map(Deferred.isDone(exit), (done) => !done),
        kill: () => kill,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: output(),
        stderr: Stream.empty,
        all: output(),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );

  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      requests.push(request.url);
      const key = requiredKeys.get(request.url);
      if (key !== undefined && request.headers.authorization !== `Bearer ${key}`) {
        return HttpClientResponse.fromWeb(request, new Response("unauthorized", { status: 401 }));
      }
      const body = serving.get(request.url);
      return HttpClientResponse.fromWeb(
        request,
        new Response(body ?? "connection refused", { status: body === undefined ? 503 : 200 }),
      );
    }),
  );

  const services = Layer.mergeAll(
    ProcessRunner.layer,
    SecureRandom.layerWebCrypto,
    Layer.succeed(HttpClient.HttpClient, http),
    Layer.mock(InferenceServerRegistry.InferenceServerRegistry)({
      refresh: (id) => Effect.sync(() => (refreshed.push(id), [])),
      // The same array the test fills, so a snapshot pushed later is seen.
      current: Effect.succeed(snapshots),
    }),
    Layer.succeed(HostProcess.Environment, { PATH: dir, PATHEXT: ".EXE" }),
    Layer.succeed(HostProcess.HomeDirectory, dir),
    Layer.succeed(CommandResolutionCache, new Map()),
  ).pipe(Layer.provideMerge(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)));

  return {
    dir,
    spawned,
    killed,
    requests,
    refreshed,
    snapshots,
    serving,
    requiredKeys,
    setReply: (next: typeof reply) => void (reply = next),
    layer: layer.pipe(
      Layer.provideMerge(services),
      Layer.provideMerge(ServerSettings.layerTest({})),
      Layer.provideMerge(Sqlite.layerMemory),
    ),
  };
});

export type World = Effect.Success<typeof makeWorld>;
