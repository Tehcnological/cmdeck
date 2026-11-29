// Ported from m3code@6a8f1b0741 apps/server/src/inference/LocalEngineManager.ts (MIT). Changes:
// Effect's process spawner and ProcessRunner instead of node:child_process, launch settings in
// SQLite, status read from each engine's loopback HTTP API, background pulls, no installer,
// updater or hardware probe, and nothing runs until a caller asks (WI-4.03).
import {
  InferenceServerId,
  type LocalEngineActionResult,
  type LocalEngineControlInput,
  LocalEngineError,
  type LocalEngineKind,
  LocalEngineLaunchConfig,
  type LocalEngineModel,
  type LocalEngineModelInput,
  type LocalEngineSaveConfigInput,
  type LocalEngineStatus,
  type LocalEnginesList,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { redactSecrets } from "@t3tools/shared/redaction";
import { resolveCommandPath, resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import * as InferenceServerRegistry from "../../inference/InferenceServerRegistry.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as Settings from "../../serverSettings.ts";
import {
  ADAPTERS,
  adapterFor,
  type EngineAdapter,
  engineBaseUrl,
  enginePort,
  parseLmStudioModels,
  parseOllamaModels,
  parseVersionOutput,
  secretArgValues,
} from "./adapters.ts";

const MAX_LOG_LINES = 200;
const PROBE_TIMEOUT = Duration.millis(1500);
/** A server that dies this soon after starting failed to start (bad flag, port in use). */
const STARTUP_GRACE = Duration.seconds(2);
const COMMAND_TIMEOUT = Duration.seconds(60);
const PULL_TIMEOUT = Duration.hours(2);
const OUTPUT_LIMIT = 64_000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export class LocalEngineManager extends Context.Service<
  LocalEngineManager,
  {
    /** Probes each engine's configured loopback port and reads versions; starts nothing. */
    readonly list: Effect.Effect<LocalEnginesList>;
    readonly control: (
      input: LocalEngineControlInput,
    ) => Effect.Effect<LocalEngineActionResult, LocalEngineError>;
    /** A pull runs in the background and shows in `pulling` and the logs. */
    readonly model: (
      input: LocalEngineModelInput,
    ) => Effect.Effect<LocalEngineActionResult, LocalEngineError>;
    readonly saveConfig: (
      input: LocalEngineSaveConfigInput,
    ) => Effect.Effect<LocalEngineStatus, LocalEngineError>;
  }
>()("t3/fork/localEngines/LocalEngineManager") {}

interface Managed {
  readonly pid: number;
  readonly scope: Scope.Closeable;
}

const fail = (detail: string) => Effect.fail(new LocalEngineError({ detail }));
const decodeConfig = Schema.decodeUnknownOption(Schema.fromJsonString(LocalEngineLaunchConfig));
const encodeConfig = Schema.encodeSync(Schema.fromJsonString(LocalEngineLaunchConfig));
const encodeOllamaBody = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      model: Schema.String,
      keep_alive: Schema.Union([Schema.String, Schema.Number]),
    }),
  ),
);

/** Whether a registered server's URL is this engine's port on this machine. */
function servesEngine(baseUrl: string, port: number): boolean {
  try {
    const url = new URL(baseUrl);
    return (
      LOOPBACK.has(url.hostname) &&
      Number(url.port) === port &&
      url.pathname.replace(/\/+$/, "") === "/v1"
    );
  } catch {
    return false;
  }
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const http = yield* HttpClient.HttpClient;
  const settings = yield* Settings.ServerSettingsService;
  const registry = yield* InferenceServerRegistry.InferenceServerRegistry;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const layerScope = yield* Effect.scope;

  const managed = new Map<LocalEngineKind, Managed>();
  const logs = new Map<LocalEngineKind, Array<string>>();
  const lastError = new Map<LocalEngineKind, string>();
  const pulling = new Map<LocalEngineKind, Set<string>>();
  const versions = new Map<string, string | undefined>();
  const lock = Semaphore.makeUnsafe(1);

  /** Credential values from each engine's launch arguments, masked in its log lines. */
  const secrets = new Map<LocalEngineKind, ReadonlyArray<string>>();
  const log = (kind: LocalEngineKind, line: string) => {
    const buffer = logs.get(kind) ?? [];
    const masked = (secrets.get(kind) ?? []).reduce(
      (text, value) => text.replaceAll(value, "[redacted]"),
      line,
    );
    buffer.push(redactSecrets(masked));
    if (buffer.length > MAX_LOG_LINES) buffer.splice(0, buffer.length - MAX_LOG_LINES);
    logs.set(kind, buffer);
  };

  const readConfig = (kind: LocalEngineKind) =>
    sql<{ readonly config_json: string }>`
      SELECT config_json FROM local_engine_configs WHERE kind = ${kind}
    `.pipe(
      Effect.map((rows) =>
        rows[0] === undefined
          ? {}
          : Option.getOrElse(decodeConfig(rows[0].config_json), () => ({})),
      ),
      Effect.orElseSucceed((): LocalEngineLaunchConfig => ({})),
    );

  const findBinary = Effect.fn("LocalEngineManager.findBinary")(function* (adapter: EngineAdapter) {
    const candidates = [
      adapter.binary,
      ...adapter.installDirs(home, env, platform).map((dir) => path.join(dir, adapter.binary)),
    ];
    for (const candidate of candidates) {
      const found = yield* resolveCommandPath(candidate).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.orElseSucceed(() => null),
      );
      if (found !== null) return found;
    }
    return undefined;
  });

  const run = (
    command: string,
    args: ReadonlyArray<string>,
    options: { readonly env?: Record<string, string>; readonly timeout?: Duration.Duration } = {},
  ) =>
    runner
      .run({
        command,
        args,
        ...(options.env ? { env: { ...env, ...options.env } } : {}),
        timeout: options.timeout ?? COMMAND_TIMEOUT,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: OUTPUT_LIMIT,
        outputMode: "truncate",
      })
      .pipe(
        Effect.map((result) => ({
          ok: result.code !== null && Number(result.code) === 0,
          output: [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n"),
          timedOut: result.timedOut,
        })),
        Effect.catch((error) =>
          Effect.succeed({ ok: false, output: error.message, timedOut: false }),
        ),
      );

  const versionOf = Effect.fn("LocalEngineManager.versionOf")(function* (
    binaryPath: string,
    args: ReadonlyArray<string>,
  ) {
    if (versions.has(binaryPath)) return versions.get(binaryPath);
    const result = yield* run(binaryPath, args, { timeout: Duration.seconds(5) });
    const version = parseVersionOutput(result.output);
    versions.set(binaryPath, version);
    return version;
  });

  const getText = (url: string): Effect.Effect<string | undefined> =>
    http.execute(HttpClientRequest.get(url)).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (body) =>
          response.status >= 200 && response.status < 300 ? body : undefined,
        ),
      ),
      Effect.timeoutOption(PROBE_TIMEOUT),
      Effect.map((result) => (result._tag === "Some" ? result.value : undefined)),
      Effect.orElseSucceed(() => undefined),
    );

  const inspect = Effect.fn("LocalEngineManager.inspect")(function* (
    adapter: EngineAdapter,
    registered: ReadonlyArray<readonly [string, { readonly baseUrl: string }]>,
  ) {
    const kind = adapter.kind;
    const launchConfig = yield* readConfig(kind);
    const port = enginePort(adapter, launchConfig);
    const baseUrl = engineBaseUrl(adapter, launchConfig);
    const supported = adapter.supported(platform, arch);
    const proc = managed.get(kind);
    const registeredServerId = registered.find(([, server]) =>
      servesEngine(server.baseUrl, port),
    )?.[0];
    const error = lastError.get(kind);
    const common = {
      kind,
      supported,
      baseUrl,
      launchConfig,
      capabilities: adapter.capabilities,
      pulling: [...(pulling.get(kind) ?? [])],
      logs: [...(logs.get(kind) ?? [])],
      managed: proc !== undefined,
      ...(proc ? { pid: proc.pid } : {}),
      ...(registeredServerId ? { registeredServerId } : {}),
      ...(error ? { lastError: error } : {}),
    };
    if (!supported) return { ...common, installed: false, running: false, models: [] };

    const binaryPath = yield* findBinary(adapter);
    const version =
      binaryPath !== undefined && adapter.versionArgs !== undefined
        ? yield* versionOf(binaryPath, adapter.versionArgs)
        : undefined;
    const served = yield* getText(`${baseUrl}/models`);
    const running = served !== undefined;
    let models: ReadonlyArray<LocalEngineModel> =
      served === undefined
        ? []
        : (InferenceServerRegistry.readModelList(served)?.models ?? []).map((model) => ({
            id: model.id,
            loaded: true,
          }));
    const root = baseUrl.replace(/\/v1$/, "");
    if (running && kind === "ollama") {
      const [tags, ps] = yield* Effect.all(
        [getText(`${root}/api/tags`), getText(`${root}/api/ps`)],
        {
          concurrency: 2,
        },
      );
      if (tags !== undefined) models = parseOllamaModels(tags, ps);
    }
    if (running && kind === "lm-studio") {
      const body = yield* getText(`${root}/api/v0/models`);
      models = (body === undefined ? undefined : parseLmStudioModels(body)) ?? models;
    }
    return {
      ...common,
      installed: binaryPath !== undefined,
      ...(binaryPath ? { binaryPath } : {}),
      ...(version ? { version } : {}),
      running,
      models,
    } satisfies LocalEngineStatus;
  });

  const registeredServers = settings.getSettings.pipe(
    Effect.map((value) => Object.entries(value.inferenceServers)),
    Effect.orElseSucceed(() => []),
  );

  const statusOf = (adapter: EngineAdapter) =>
    Effect.flatMap(registeredServers, (registered) => inspect(adapter, registered));

  /** Registers the engine as an inference server, or turns its existing entry back on. */
  const register = Effect.fn("LocalEngineManager.register")(function* (
    adapter: EngineAdapter,
    config: LocalEngineLaunchConfig,
  ) {
    if (config.autoRegister === false) return;
    const port = enginePort(adapter, config);
    const existing = (yield* registeredServers).find(([, server]) =>
      servesEngine(server.baseUrl, port),
    );
    const id = InferenceServerId.make(existing?.[0] ?? `local-${adapter.kind}`);
    if (existing === undefined || !existing[1].enabled) {
      yield* settings
        .updateSettings({
          inferenceServers: {
            [id]:
              existing === undefined
                ? {
                    displayName: `${adapter.displayName} (local)`,
                    baseUrl: engineBaseUrl(adapter, config),
                    apiKey: "",
                    enabled: true,
                  }
                : { ...existing[1], enabled: true },
          },
        })
        .pipe(Effect.ignore);
    }
    yield* registry.refresh(id).pipe(Effect.ignore);
  });

  const spawnServer = Effect.fn("LocalEngineManager.spawnServer")(function* (
    adapter: EngineAdapter,
    binaryPath: string,
    config: LocalEngineLaunchConfig,
  ) {
    const kind = adapter.kind;
    const spec = adapter.buildStart(config);
    secrets.set(kind, secretArgValues(spec.args));
    const scope = yield* Scope.fork(layerScope);
    const resolved = yield* resolveSpawnCommand(
      binaryPath,
      spec.args,
      spec.env ? { env: { ...env, ...spec.env } } : {},
    );
    const child = yield* spawner
      .spawn(
        ChildProcess.make(resolved.command, resolved.args, {
          ...(spec.env ? { env: spec.env, extendEnv: true } : {}),
          shell: resolved.shell,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          forceKillAfter: "3 seconds",
        }),
      )
      .pipe(
        Scope.provide(scope),
        Effect.catchCause((cause) =>
          Scope.close(scope, Exit.void).pipe(
            Effect.andThen(fail(`Could not start ${adapter.displayName}: ${String(cause)}`)),
          ),
        ),
      );
    const pid = Number(child.pid);
    // Arguments stay out of the log: extra arguments may carry an API key.
    log(kind, `[cmdeck] started ${adapter.binary} (pid ${pid})`);
    lastError.delete(kind);
    managed.set(kind, { pid, scope });
    const exited = yield* Deferred.make<number>();
    const output = yield* Stream.merge(child.stdout, child.stderr).pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => Effect.sync(() => log(kind, line))),
      Effect.ignore,
      Effect.forkIn(scope),
    );
    yield* child.exitCode.pipe(
      Effect.map(Number),
      Effect.orElseSucceed(() => -1),
      // Its last lines (why it exited) first; a grandchild holding the pipe open cannot stall this.
      Effect.tap(() => Fiber.await(output).pipe(Effect.timeout("1 second"), Effect.ignore)),
      Effect.flatMap((code) =>
        Effect.sync(() => {
          if (managed.get(kind)?.pid === pid) managed.delete(kind);
          log(kind, `[cmdeck] ${adapter.binary} exited with code ${code}`);
          if (code !== 0) lastError.set(kind, `Exited with code ${code}`);
        }).pipe(Effect.andThen(Deferred.succeed(exited, code))),
      ),
      Effect.forkIn(scope),
    );
    const early = yield* Deferred.await(exited).pipe(
      Effect.asSome,
      Effect.timeoutOrElse({ duration: STARTUP_GRACE, orElse: () => Effect.succeedNone }),
    );
    if (Option.isSome(early)) {
      yield* Scope.close(scope, Exit.void);
      const tail = (logs.get(kind) ?? []).slice(-4).join("\n");
      return yield* fail(`${adapter.displayName} exited with code ${early.value}.\n${tail}`);
    }
  });

  const requireInstalled = Effect.fn("LocalEngineManager.requireInstalled")(function* (
    adapter: EngineAdapter,
  ) {
    if (!adapter.supported(platform, arch)) {
      return yield* fail(`${adapter.displayName} does not run on this computer.`);
    }
    const binaryPath = yield* findBinary(adapter);
    if (binaryPath === undefined) {
      return yield* fail(`${adapter.displayName} is not installed on this computer.`);
    }
    return binaryPath;
  });

  const stop = Effect.fn("LocalEngineManager.stop")(function* (
    adapter: EngineAdapter,
    binaryPath: string,
  ) {
    const proc = managed.get(adapter.kind);
    if (proc !== undefined) {
      managed.delete(adapter.kind);
      yield* Scope.close(proc.scope, Exit.void);
      log(adapter.kind, `[cmdeck] stopped ${adapter.binary}`);
      return `Stopped ${adapter.displayName}.`;
    }
    if (adapter.start === "cli") {
      const result = yield* run(binaryPath, ["server", "stop"]);
      log(adapter.kind, `[cmdeck] lms server stop: ${result.ok ? "ok" : result.output}`);
      if (!result.ok) return yield* fail(result.output || `Could not stop ${adapter.displayName}.`);
      return `Stopped the ${adapter.displayName} server.`;
    }
    const config = yield* readConfig(adapter.kind);
    if ((yield* getText(`${engineBaseUrl(adapter, config)}/models`)) !== undefined) {
      return yield* fail(
        `${adapter.displayName} was started outside CMDeck. Stop it where it was started.`,
      );
    }
    return `${adapter.displayName} is not running.`;
  });

  const start = Effect.fn("LocalEngineManager.start")(function* (
    adapter: EngineAdapter,
    binaryPath: string,
  ) {
    const config = yield* readConfig(adapter.kind);
    const port = enginePort(adapter, config);
    if (managed.has(adapter.kind)) return `${adapter.displayName} is already running.`;
    if ((yield* getText(`${engineBaseUrl(adapter, config)}/models`)) !== undefined) {
      yield* register(adapter, config);
      return `${adapter.displayName} is already running on port ${port}.`;
    }
    if (adapter.start === "cli") {
      const { args } = adapter.buildStart(config);
      secrets.set(adapter.kind, secretArgValues(args));
      const result = yield* run(binaryPath, args);
      log(adapter.kind, `[cmdeck] lms server start: ${result.ok ? "ok" : result.output}`);
      if (!result.ok) {
        lastError.set(adapter.kind, result.output);
        return yield* fail(result.output || `Could not start ${adapter.displayName}.`);
      }
      lastError.delete(adapter.kind);
      if (config.model !== undefined) yield* loadModel(adapter, binaryPath, config.model, config);
    } else {
      yield* spawnServer(adapter, binaryPath, config);
    }
    yield* register(adapter, config);
    return `Started ${adapter.displayName} on port ${port}.`;
  });

  const loadModel = Effect.fn("LocalEngineManager.loadModel")(function* (
    adapter: EngineAdapter,
    binaryPath: string,
    model: string,
    config: LocalEngineLaunchConfig,
  ) {
    if (adapter.kind === "ollama") {
      const body = encodeOllamaBody({ model, keep_alive: "10m" });
      return yield* ollamaGenerate(engineBaseUrl(adapter, config), body);
    }
    return yield* run(binaryPath, [
      "load",
      model,
      "--yes",
      ...(config.contextLength ? ["-c", String(config.contextLength)] : []),
    ]);
  });

  const ollamaGenerate = (baseUrl: string, body: string) =>
    http
      .execute(
        HttpClientRequest.post(`${baseUrl.replace(/\/v1$/, "")}/api/generate`).pipe(
          HttpClientRequest.bodyText(body, "application/json"),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => ({
            ok: response.status >= 200 && response.status < 300,
            output: response.status >= 200 && response.status < 300 ? "" : text.slice(0, 2000),
            timedOut: false,
          })),
        ),
        Effect.timeoutOption(Duration.minutes(5)),
        Effect.map(Option.getOrElse(() => ({ ok: false, output: "Timed out.", timedOut: true }))),
        Effect.catch((error) =>
          Effect.succeed({ ok: false, output: error.message, timedOut: false }),
        ),
      );

  const control = Effect.fn("LocalEngineManager.control")(function* (
    input: LocalEngineControlInput,
  ) {
    const adapter = adapterFor(input.kind);
    const binaryPath = yield* requireInstalled(adapter);
    const message = yield* lock.withPermits(1)(
      input.action === "start"
        ? start(adapter, binaryPath)
        : input.action === "stop"
          ? stop(adapter, binaryPath)
          : stop(adapter, binaryPath).pipe(
              Effect.catch(() => Effect.void),
              Effect.andThen(start(adapter, binaryPath)),
            ),
    );
    return { engine: yield* statusOf(adapter), message } satisfies LocalEngineActionResult;
  });

  const pull = (
    adapter: EngineAdapter,
    binaryPath: string,
    model: string,
    args: string[],
    env?: Record<string, string>,
  ) => {
    const set = pulling.get(adapter.kind) ?? new Set();
    pulling.set(adapter.kind, set.add(model));
    log(adapter.kind, `[cmdeck] pulling ${model}`);
    return run(binaryPath, args, { timeout: PULL_TIMEOUT, ...(env ? { env } : {}) }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          log(
            adapter.kind,
            result.ok
              ? `[cmdeck] pulled ${model}`
              : `[cmdeck] pull of ${model} failed: ${result.timedOut ? "timed out" : result.output.split("\n").slice(-3).join(" ")}`,
          );
          if (!result.ok) lastError.set(adapter.kind, `Could not pull ${model}.`);
        }),
      ),
      Effect.ensuring(Effect.sync(() => pulling.get(adapter.kind)?.delete(model))),
      Effect.forkIn(layerScope),
    );
  };

  const model = Effect.fn("LocalEngineManager.model")(function* (input: LocalEngineModelInput) {
    const adapter = adapterFor(input.kind);
    const binaryPath = yield* requireInstalled(adapter);
    const allowed =
      input.action === "pull"
        ? adapter.capabilities.pull
        : input.action === "remove"
          ? adapter.capabilities.remove
          : adapter.capabilities.loadUnload;
    if (!allowed) {
      return yield* fail(
        adapter.kind === "lm-studio" && input.action === "remove"
          ? "LM Studio removes models in its own app (My Models)."
          : `${adapter.displayName} serves the model set in its launch settings. Change it there and restart.`,
      );
    }
    const config = yield* readConfig(adapter.kind);
    // Checked with no yield before `pull` records it, so two clicks start one download.
    if (pulling.get(adapter.kind)?.has(input.model)) {
      return yield* fail(`${input.model} is already downloading.`);
    }
    const ollamaEnv =
      adapter.kind === "ollama"
        ? { OLLAMA_HOST: `127.0.0.1:${enginePort(adapter, config)}` }
        : undefined;
    let message: string;
    if (input.action === "pull") {
      yield* pull(
        adapter,
        binaryPath,
        input.model,
        adapter.kind === "ollama" ? ["pull", input.model] : ["get", input.model, "--yes"],
        ollamaEnv,
      );
      message = `Pulling ${input.model}. Progress shows in the logs.`;
    } else {
      const result =
        input.action === "load"
          ? yield* loadModel(adapter, binaryPath, input.model, config)
          : input.action === "unload"
            ? adapter.kind === "ollama"
              ? yield* ollamaGenerate(
                  engineBaseUrl(adapter, config),
                  encodeOllamaBody({ model: input.model, keep_alive: 0 }),
                )
              : yield* run(binaryPath, ["unload", input.model])
            : yield* run(binaryPath, ["rm", input.model], ollamaEnv ? { env: ollamaEnv } : {});
      log(
        adapter.kind,
        `[cmdeck] ${input.action} ${input.model}: ${result.ok ? "ok" : result.output}`,
      );
      if (!result.ok) {
        return yield* fail(result.output || `Could not ${input.action} ${input.model}.`);
      }
      message = `Done: ${input.action} ${input.model}.`;
    }
    return { engine: yield* statusOf(adapter), message } satisfies LocalEngineActionResult;
  });

  const saveConfig = Effect.fn("LocalEngineManager.saveConfig")(function* (
    input: LocalEngineSaveConfigInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const json = encodeConfig(input.launchConfig);
    yield* lock
      .withPermits(1)(
        sql`INSERT INTO local_engine_configs (kind, config_json, updated_at)
        VALUES (${input.kind}, ${json}, ${now})
        ON CONFLICT (kind) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`,
      )
      .pipe(
        Effect.mapError(() => new LocalEngineError({ detail: "Could not save the settings." })),
      );
    return yield* statusOf(adapterFor(input.kind));
  });

  const list = Effect.gen(function* () {
    const registered = yield* registeredServers;
    const engines = yield* Effect.forEach(ADAPTERS, (adapter) => inspect(adapter, registered), {
      concurrency: "unbounded",
    });
    return {
      engines,
      checkedAt: DateTime.formatIso(yield* DateTime.now),
    } satisfies LocalEnginesList;
  }).pipe(Effect.withSpan("LocalEngineManager.list"));

  return LocalEngineManager.of({ list, control, model, saveConfig });
});

export const layer = Layer.effect(LocalEngineManager, make);
