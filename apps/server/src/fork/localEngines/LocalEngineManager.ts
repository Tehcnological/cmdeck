// Ported from m3code@6a8f1b0741 apps/server/src/inference/LocalEngineManager.ts (MIT). Changes:
// Effect's process spawner and ProcessRunner instead of node:child_process, launch settings in
// SQLite, status read from each engine's loopback HTTP API, background pulls, no installer,
// updater or hardware probe, and nothing runs until a caller asks (WI-4.03).
import {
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
} from "@t3tools/contracts/fork";
import { InferenceServerId } from "@t3tools/contracts/inference";
import type { InferenceServerConfig } from "@t3tools/contracts/settings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { errorTag } from "@t3tools/shared/errorTag";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { redactSecrets } from "@t3tools/shared/redaction";
import {
  resolveCommandPath,
  resolveSpawnCommand,
  WindowsShellEnvironment,
} from "@t3tools/shared/shell";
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
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import * as InferenceServerRegistry from "../../inference/InferenceServerRegistry.ts";
import { refreshWindowsPath } from "../../os-jank.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as SecretResolverLayer from "../../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../../secrets/settingsSecretValue.ts";
import * as Settings from "../../serverSettings.ts";
import {
  ADAPTERS,
  adapterFor,
  type EngineAdapter,
  engineBaseUrl,
  enginePort,
  parseLmStudioModels,
  parseOllamaModels,
  parseStudioModels,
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
    /**
     * Unloads loaded models CMDeck loaded (an engine's launch model, a Load here) or used on that
     * engine's address, leaving other apps' models and the engines running. Returns the models unloaded.
     */
    readonly unloadOwn: (
      used: ReadonlyArray<{ readonly baseUrl: string; readonly model: string }>,
    ) => Effect.Effect<ReadonlyArray<string>>;
  }
>()("t3/fork/localEngines/LocalEngineManager") {}

type Registered = ReadonlyArray<readonly [string, InferenceServerConfig]>;

interface Managed {
  readonly pid: number;
  readonly scope: Scope.Closeable;
}

/** What answers a GET of the engine's `/v1/models`. */
type Probe =
  | { readonly _tag: "Down" }
  /** `identity` is the body of the engine's own identity GET, when it has one. */
  | { readonly _tag: "Models"; readonly body: string; readonly identity?: string }
  | { readonly _tag: "Unauthorized" }
  | { readonly _tag: "OtherService" };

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
const encodeModelBody = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ model: Schema.String })),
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
  const readWindowsEnvironment = yield* WindowsShellEnvironment;
  const secretResolver = yield* SecretResolver.SecretResolver;
  const layerScope = yield* Effect.scope;

  const managed = new Map<LocalEngineKind, Managed>();
  /** A string is one line; an object is a command's output, redrawn in place as it runs. */
  const logs = new Map<LocalEngineKind, Array<string | { lines: ReadonlyArray<string> }>>();
  const lastError = new Map<LocalEngineKind, string>();
  const pulling = new Map<LocalEngineKind, Set<string>>();
  const loadedHere = new Map<LocalEngineKind, Set<string>>();
  const versions = new Map<string, string | undefined>();
  const lock = Semaphore.makeUnsafe(1);

  /** Credential values from each engine's launch arguments, masked in its log lines. */
  const secrets = new Map<LocalEngineKind, ReadonlyArray<string>>();
  const mask = (kind: LocalEngineKind, line: string) =>
    redactSecrets(
      (secrets.get(kind) ?? []).reduce((text, value) => text.replaceAll(value, "[redacted]"), line),
    );
  const append = (kind: LocalEngineKind, entry: string | { lines: ReadonlyArray<string> }) => {
    const buffer = logs.get(kind) ?? [];
    buffer.push(entry);
    if (buffer.length > MAX_LOG_LINES) buffer.splice(0, buffer.length - MAX_LOG_LINES);
    logs.set(kind, buffer);
  };
  const log = (kind: LocalEngineKind, line: string) => append(kind, mask(kind, line));
  const logLines = (kind: LocalEngineKind) =>
    (logs.get(kind) ?? [])
      .flatMap((entry) => (typeof entry === "string" ? [entry] : entry.lines))
      .slice(-MAX_LOG_LINES);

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

  // An engine installed since launch is on the registry PATH only; a burst of lists shares one read.
  const refreshPath = yield* refreshWindowsPath().pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Environment, env),
    Effect.provideService(WindowsShellEnvironment, readWindowsEnvironment),
    Effect.ignore,
    Effect.cachedWithTTL(Duration.seconds(10)),
  );

  const lookUpBinary = Effect.fn("LocalEngineManager.lookUpBinary")(function* (
    adapter: EngineAdapter,
  ) {
    const candidates = [
      adapter.binary,
      ...adapter.installDirs(home, env, platform).map((dir) => path.join(dir, adapter.binary)),
    ];
    for (const candidate of candidates) {
      const found = yield* resolveCommandPath(candidate).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(HostProcess.Environment, env),
        Effect.orElseSucceed(() => null),
      );
      if (found !== null) return found;
    }
    return undefined;
  });

  const findBinary = (adapter: EngineAdapter) =>
    lookUpBinary(adapter).pipe(
      Effect.filterOrElse(
        (found) => found !== undefined,
        () => Effect.andThen(refreshPath, lookUpBinary(adapter)),
      ),
    );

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

  const get = (url: string, apiKey: string) =>
    HttpClientRequest.get(url).pipe(
      apiKey === "" ? (request) => request : HttpClientRequest.bearerToken(apiKey),
    );

  /** The status and body of a GET, or undefined when nothing answers in time. */
  const fetch = (
    url: string,
    apiKey: string,
  ): Effect.Effect<{ readonly status: number; readonly body: string } | undefined> =>
    http.execute(get(url, apiKey)).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (body) => ({ status: response.status, body })),
      ),
      Effect.timeoutOption(PROBE_TIMEOUT),
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );

  const getText = (url: string, apiKey: string) =>
    Effect.map(fetch(url, apiKey), (result) =>
      result !== undefined && result.status >= 200 && result.status < 300 ? result.body : undefined,
    );

  /** The key of the inference server registered for this port, as `InferenceServerRegistry.probe` sends it. */
  const apiKeyFor = (registered: Registered, port: number) => {
    const server = registered.find(([, entry]) => servesEngine(entry.baseUrl, port))?.[1];
    return server === undefined
      ? Effect.succeed("")
      : requireSettingsSecret(secretResolver, server.apiKey).pipe(
          Effect.map((value) => value.trim()),
          Effect.orElseSucceed(() => ""),
        );
  };

  const probe = Effect.fn("LocalEngineManager.probe")(function* (
    adapter: EngineAdapter,
    baseUrl: string,
    apiKey: string,
  ): Effect.fn.Return<Probe> {
    type Answer = { readonly status: number; readonly body: string };
    const unauthorized = (answer: Answer | undefined) =>
      answer?.status === 401 || answer?.status === 403;
    const ok = (answer: Answer | undefined): answer is Answer =>
      answer !== undefined && answer.status >= 200 && answer.status < 300;
    // Engines share the OpenAI model list, so each is told apart by an endpoint of its own.
    const root = baseUrl.replace(/\/v1$/, "");
    const claim = (identity: NonNullable<EngineAdapter["identity"]>) =>
      fetch(`${root}${identity.path}`, apiKey);
    let known: Answer | undefined;
    if (adapter.identity?.anonymous === true) {
      known = yield* fetch(`${root}${adapter.identity.path}`, "");
      if (known === undefined || known.status >= 500) return { _tag: "Down" };
      if (!ok(known) || !adapter.identity.matches(known.body)) return { _tag: "OtherService" };
    }
    const listed = yield* fetch(`${baseUrl}/models`, apiKey);
    if (unauthorized(listed)) return { _tag: "Unauthorized" };
    // llama.cpp answers 503 while it loads its model.
    if (listed === undefined || listed.status >= 500) return { _tag: "Down" };
    if (!ok(listed) || InferenceServerRegistry.readModelList(listed.body) === undefined) {
      return { _tag: "OtherService" };
    }
    if (known !== undefined) return { _tag: "Models", body: listed.body, identity: known.body };
    if (adapter.identity !== undefined) {
      const answer = yield* claim(adapter.identity);
      if (unauthorized(answer)) return { _tag: "Unauthorized" };
      return ok(answer) && adapter.identity.matches(answer.body)
        ? { _tag: "Models", body: listed.body, identity: answer.body }
        : { _tag: "OtherService" };
    }
    const others = yield* Effect.forEach(
      ADAPTERS.flatMap((other) => (other.identity === undefined ? [] : [other.identity])),
      (identity) =>
        Effect.map(claim(identity), (answer) => ok(answer) && identity.matches(answer.body)),
      { concurrency: "unbounded" },
    );
    return others.some(Boolean) ? { _tag: "OtherService" } : { _tag: "Models", body: listed.body };
  });

  const probeEngine = Effect.fn("LocalEngineManager.probeEngine")(function* (
    adapter: EngineAdapter,
    config: LocalEngineLaunchConfig,
  ) {
    const apiKey = yield* apiKeyFor(yield* registeredServers, enginePort(adapter, config));
    return yield* probe(adapter, engineBaseUrl(adapter, config), apiKey);
  });

  const inspect = Effect.fn("LocalEngineManager.inspect")(function* (
    adapter: EngineAdapter,
    registered: Registered,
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
      logs: logLines(kind),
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
    const apiKey = yield* apiKeyFor(registered, port);
    const served = yield* probe(adapter, baseUrl, apiKey);
    const listed = served._tag === "Models";
    let models: ReadonlyArray<LocalEngineModel> = listed
      ? (InferenceServerRegistry.readModelList(served.body)?.models ?? []).map((model) => ({
          id: model.id,
          loaded: true,
        }))
      : [];
    const root = baseUrl.replace(/\/v1$/, "");
    if (listed && kind === "ollama") {
      const [tags, ps] = yield* Effect.all(
        [getText(`${root}/api/tags`, apiKey), getText(`${root}/api/ps`, apiKey)],
        {
          concurrency: 2,
        },
      );
      if (tags !== undefined) models = parseOllamaModels(tags, ps);
    }
    if (served._tag === "Models" && served.identity !== undefined && kind === "lm-studio") {
      models = parseLmStudioModels(served.identity) ?? models;
    }
    if (listed && kind === "unsloth-studio") models = parseStudioModels(served.body) ?? models;
    return {
      ...common,
      installed: binaryPath !== undefined,
      ...(binaryPath ? { binaryPath } : {}),
      ...(version ? { version } : {}),
      // A server that rejects the key is still running; it only hides its models.
      running: listed || served._tag === "Unauthorized",
      ...(served._tag === "Unauthorized"
        ? { portIssue: "unauthorized" as const }
        : served._tag === "OtherService"
          ? { portIssue: "otherService" as const }
          : {}),
      models,
    } satisfies LocalEngineStatus;
  });

  const registeredServers: Effect.Effect<Registered> = settings.getSettings.pipe(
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
    if (config.autoRegister === false || adapter.keyed === true) return;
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
      const tail = logLines(kind).slice(-4).join("\n");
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
      // Ends the whole process tree (taskkill /T, or the process group), so Studio's llama-server too.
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
    const served = yield* probeEngine(adapter, yield* readConfig(adapter.kind));
    if (served._tag === "Models" || served._tag === "Unauthorized") {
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
    const served = yield* probeEngine(adapter, config);
    if (served._tag === "Models") {
      yield* register(adapter, config);
      return `${adapter.displayName} is already running on port ${port}.`;
    }
    if (served._tag === "Unauthorized") {
      const unregistered =
        adapter.keyed === true &&
        !(yield* registeredServers).some(([, server]) => servesEngine(server.baseUrl, port));
      return yield* fail(
        unregistered
          ? `${adapter.displayName} is already running on port ${port}. Add it as an inference server with its API key.`
          : `${adapter.displayName} is running on port ${port} but rejected the API key. Set the key on its inference server.`,
      );
    }
    if (served._tag === "OtherService") {
      return yield* fail(
        `Port ${port} is in use by another service. Choose another port in the launch settings.`,
      );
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
      if (config.model !== undefined) {
        const loaded = yield* loadModel(adapter, binaryPath, config.model, config);
        log(adapter.kind, `[cmdeck] load ${config.model}: ${loaded.ok ? "ok" : loaded.output}`);
        if (!loaded.ok) {
          // The server is up, so it is still registered; only the model is missing.
          yield* register(adapter, config);
          const detail =
            `Started ${adapter.displayName}, but could not load ${config.model}.\n${loaded.output}`.trim();
          lastError.set(adapter.kind, detail);
          return yield* fail(detail);
        }
      }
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
    if (adapter.kind === "unsloth-studio") return yield* studioModel("load", model, config);
    return yield* run(binaryPath, [
      "load",
      model,
      "--yes",
      ...(config.contextLength ? ["-c", String(config.contextLength)] : []),
    ]);
  });

  const ollamaGenerate = (baseUrl: string, body: string) =>
    post(`${baseUrl.replace(/\/v1$/, "")}/api/generate`, body, "");

  /** Studio's llama-server-style `/models/load` and `/models/unload`, with its inference server's key. */
  const studioModel = Effect.fn("LocalEngineManager.studioModel")(function* (
    action: "load" | "unload",
    model: string,
    config: LocalEngineLaunchConfig,
  ) {
    const adapter = adapterFor("unsloth-studio");
    const port = enginePort(adapter, config);
    const registered = yield* registeredServers;
    if (!registered.some(([, server]) => servesEngine(server.baseUrl, port))) {
      return {
        ok: false,
        output: `Add ${adapter.displayName} as an inference server with its API key first.`,
        timedOut: false,
      };
    }
    const apiKey = yield* apiKeyFor(registered, port);
    const root = engineBaseUrl(adapter, config).replace(/\/v1$/, "");
    if (action === "load") {
      // Studio downloads a model a load names that it lacks; CMDeck pulls nothing from Studio.
      const listed = yield* getText(`${root}/v1/models`, apiKey);
      const wanted = model.toLowerCase();
      const downloaded = (listed === undefined ? undefined : parseStudioModels(listed)) ?? [];
      if (!downloaded.some((entry) => entry.id.toLowerCase() === wanted)) {
        return {
          ok: false,
          output: `${model} is not downloaded in ${adapter.displayName}. Download it in Studio first.`,
          timedOut: false,
        };
      }
    }
    return yield* post(`${root}/models/${action}`, encodeModelBody({ model }), apiKey);
  });

  const post = (url: string, body: string, apiKey: string) =>
    http
      .execute(
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.bodyText(body, "application/json"),
          apiKey === "" ? (request) => request : HttpClientRequest.bearerToken(apiKey),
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
          : stop(adapter, binaryPath).pipe(Effect.andThen(start(adapter, binaryPath))),
    );
    return { engine: yield* statusOf(adapter), message } satisfies LocalEngineActionResult;
  });

  /** Runs a command to its exit code, writing each output line to the engine's log as it arrives. */
  const runLogged = Effect.fn("LocalEngineManager.runLogged")(function* (
    kind: LocalEngineKind,
    binaryPath: string,
    args: ReadonlyArray<string>,
    extraEnv: Record<string, string> | undefined,
  ) {
    const resolved = yield* resolveSpawnCommand(
      binaryPath,
      args,
      extraEnv ? { env: { ...env, ...extraEnv } } : {},
    );
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, {
        ...(extraEnv ? { env: extraEnv, extendEnv: true } : {}),
        shell: resolved.shell,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        forceKillAfter: "3 seconds",
      }),
    );
    // Progress redraws in place (carriage returns, cursor-up, erase-to-EOL), so fold chunks onto
    // a tiny row buffer and keep only what is currently on screen.
    const block: { lines: ReadonlyArray<string> } = { lines: [] };
    append(kind, block);
    const rows: Array<string> = [""];
    let row = 0;
    let col = 0;
    let pending = "";
    const feedProgress = (chunk: string) => {
      const input = pending + chunk;
      pending = "";
      let i = 0;
      while (i < input.length) {
        const ch = input[i]!;
        if (ch === "\u001b") {
          if (i + 1 >= input.length) {
            pending = input.slice(i);
            break;
          }
          if (input[i + 1] === "[") {
            let j = i + 2;
            while (j < input.length && !/[A-Za-z]/.test(input[j]!)) j++;
            if (j >= input.length) {
              pending = input.slice(i);
              break;
            }
            const cmd = input[j]!;
            const param = input.slice(i + 2, j);
            if (cmd === "A") {
              row = Math.max(0, row - (Number.parseInt(param, 10) || 1));
            } else if (cmd === "G") {
              col = Math.max(0, (Number.parseInt(param, 10) || 1) - 1);
            } else if (cmd === "K") {
              rows[row] = (rows[row] ?? "").slice(0, col);
            }
            i = j + 1;
            continue;
          }
          i += 2;
          continue;
        }
        if (ch === "\r") {
          col = 0;
          i++;
          continue;
        }
        if (ch === "\n") {
          row++;
          col = 0;
          while (rows.length <= row) rows.push("");
          if (rows.length > MAX_LOG_LINES * 2) {
            const drop = rows.length - MAX_LOG_LINES;
            rows.splice(0, drop);
            row = Math.max(0, row - drop);
          }
          i++;
          continue;
        }
        const cur = rows[row] ?? "";
        const padded = col > cur.length ? cur + " ".repeat(col - cur.length) : cur;
        rows[row] = padded.slice(0, col) + ch + padded.slice(col + 1);
        col++;
        i++;
      }
    };
    yield* Stream.merge(Stream.decodeText(child.stdout), Stream.decodeText(child.stderr)).pipe(
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          feedProgress(chunk);
          block.lines = rows
            .map((line) => mask(kind, line.trim()))
            .filter((line) => line !== "")
            .slice(-MAX_LOG_LINES);
        }),
      ),
      Effect.ignore,
    );
    return Number(yield* child.exitCode);
  });

  const pull = (
    adapter: EngineAdapter,
    binaryPath: string,
    model: string,
    args: string[],
    extraEnv?: Record<string, string>,
  ) => {
    const kind = adapter.kind;
    const set = pulling.get(kind) ?? new Set();
    pulling.set(kind, set.add(model));
    log(kind, `[cmdeck] pulling ${model}`);
    // Output goes to the log as it arrives.
    return runLogged(kind, binaryPath, args, extraEnv).pipe(
      Effect.scoped,
      Effect.timeoutOption(PULL_TIMEOUT),
      Effect.map(Option.getOrElse(() => "timed out")),
      Effect.orElseSucceed(() => "could not run"),
      Effect.tap((code) =>
        Effect.sync(() => {
          const ok = code === 0;
          log(
            kind,
            ok
              ? `[cmdeck] pulled ${model}`
              : `[cmdeck] pull of ${model} failed: ${typeof code === "number" ? `exit code ${code}` : code}`,
          );
          if (!ok) lastError.set(kind, `Could not pull ${model}.`);
        }),
      ),
      Effect.ensuring(Effect.sync(() => pulling.get(adapter.kind)?.delete(model))),
      Effect.forkIn(layerScope),
    );
  };

  const model = Effect.fn("LocalEngineManager.model")(function* (input: LocalEngineModelInput) {
    const adapter = adapterFor(input.kind);
    // Ollama's and Studio's load and unload are HTTP calls, so they work without the CLI on PATH.
    const overHttp =
      (input.action === "load" || input.action === "unload") &&
      (adapter.kind === "ollama" || adapter.kind === "unsloth-studio");
    const binaryPath = overHttp ? "" : yield* requireInstalled(adapter);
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
          : adapter.kind === "unsloth-studio"
            ? "Unsloth Studio downloads and removes models in its own app."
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
              : adapter.kind === "unsloth-studio"
                ? yield* studioModel("unload", input.model, config)
                : yield* run(binaryPath, ["unload", input.model])
            : yield* run(binaryPath, ["rm", input.model], ollamaEnv ? { env: ollamaEnv } : {});
      log(
        adapter.kind,
        `[cmdeck] ${input.action} ${input.model}: ${result.ok ? "ok" : result.output}`,
      );
      if (!result.ok) {
        return yield* fail(result.output || `Could not ${input.action} ${input.model}.`);
      }
      if (input.action === "load") {
        loadedHere.set(adapter.kind, (loadedHere.get(adapter.kind) ?? new Set()).add(input.model));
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
        Effect.tapError((cause) =>
          Effect.logWarning("local-engines.save-config-failed", { errorTag: errorTag(cause) }),
        ),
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

  const unloadOwn = Effect.fn("LocalEngineManager.unloadOwn")(function* (
    used: ReadonlyArray<{ readonly baseUrl: string; readonly model: string }>,
  ) {
    const { engines } = yield* list;
    const usedOn = (engine: LocalEngineStatus, model: string) =>
      used.some(
        (entry) =>
          entry.model === model &&
          servesEngine(entry.baseUrl, Number(new URL(engine.baseUrl).port)),
      );
    const targets = engines.flatMap((engine) =>
      engine.running && engine.capabilities.loadUnload
        ? engine.models
            .filter(
              (candidate) =>
                candidate.loaded &&
                (candidate.id === engine.launchConfig.model ||
                  loadedHere.get(engine.kind)?.has(candidate.id) === true ||
                  // A used Studio model goes through unloadFromStudio, which reaches it at any address.
                  (engine.kind !== "unsloth-studio" && usedOn(engine, candidate.id))),
            )
            .map((candidate) => ({ kind: engine.kind, model: candidate.id }))
        : [],
    );
    const unloaded = yield* Effect.forEach(targets, (target) =>
      model({ ...target, action: "unload" }).pipe(
        Effect.as([target.model]),
        Effect.orElseSucceed(() => []),
      ),
    );
    const fromStudio = yield* Effect.forEach(used, unloadFromStudio, { concurrency: 4 });
    return [...unloaded.flat(), ...fromStudio.flat()];
  });

  /**
   * A model CMDeck used on a registered Unsloth Studio server, at whatever address it was added, is
   * unloaded through Studio's llama-server-style `/models/unload`.
   */
  const unloadFromStudio = Effect.fn("LocalEngineManager.unloadFromStudio")(function* (entry: {
    readonly baseUrl: string;
    readonly model: string;
  }) {
    const [id, server] =
      (yield* registeredServers).find(
        ([, config]) => config.enabled && config.baseUrl === entry.baseUrl,
      ) ?? [];
    if (id === undefined || server === undefined) return [];
    const snapshot = (yield* registry.current).find((candidate) => candidate.id === id);
    if (snapshot?.engine !== InferenceServerRegistry.UNSLOTH_STUDIO) return [];
    const endpoint = InferenceServerRegistry.parseBaseUrl(server.baseUrl);
    if ("error" in endpoint) return [];
    const apiKey = yield* requireSettingsSecret(secretResolver, server.apiKey).pipe(
      Effect.map((value) => value.trim()),
      Effect.orElseSucceed(() => ""),
    );
    const resident = yield* getText(`${endpoint.origin}/api/inference/loaded-models`, apiKey);
    const loaded =
      resident === undefined ? undefined : InferenceServerRegistry.readModelList(resident);
    if (!loaded?.models.some((candidate) => candidate.id === entry.model)) return [];
    const request = HttpClientRequest.post(`${endpoint.origin}/models/unload`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ model: entry.model }),
      apiKey === "" ? (request) => request : HttpClientRequest.bearerToken(apiKey),
    );
    // Studio refuses (409) while a chat still generates on the model; that model stays loaded.
    const ok = yield* http.execute(request).pipe(
      Effect.map((response) => response.status >= 200 && response.status < 300),
      Effect.timeoutOption(Duration.minutes(5)),
      Effect.map(Option.getOrElse(() => false)),
      Effect.orElseSucceed(() => false),
    );
    return ok ? [entry.model] : [];
  });

  return LocalEngineManager.of({ list, control, model, saveConfig, unloadOwn });
});

export const layer = Layer.effect(LocalEngineManager, make).pipe(
  Layer.provide(SecretResolverLayer.layer),
);
