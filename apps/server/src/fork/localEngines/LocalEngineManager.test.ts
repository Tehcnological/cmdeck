import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { LocalEngineKind } from "@t3tools/contracts/fork";
import { InferenceServerId } from "@t3tools/contracts/inference";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { WindowsShellEnvironment } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../../serverSettings.ts";
import { LocalEngineManager } from "./LocalEngineManager.ts";
import { makeWorld, type World } from "./localEngines.testkit.ts";

const withWorld = <A, E>(
  body: (
    world: World,
  ) => Effect.Effect<
    A,
    E,
    LocalEngineManager | ServerSettings.ServerSettingsService | FileSystem.FileSystem | Path.Path
  >,
) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    return yield* body(world).pipe(Effect.provide(world.layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const serverStarts = (world: World) =>
  world.spawned.filter((entry) => !entry.args.includes("--version") && entry.args[0] !== "version");

/** Advances virtual time until `done`: forked work (startup grace, background pulls) runs on it. */
const until = (done: () => boolean) =>
  Effect.gen(function* () {
    for (let step = 0; step < 200 && !done(); step++) yield* TestClock.adjust("100 millis");
    expect(done()).toBe(true);
  });

/** `control` waits out the startup grace for an early exit, so it runs on virtual time. */
const control = (kind: LocalEngineKind, action: "start" | "stop" | "restart") =>
  Effect.gen(function* () {
    const engines = yield* LocalEngineManager;
    const fiber = yield* Effect.forkChild(Effect.result(engines.control({ kind, action })));
    yield* until(() => fiber.pollUnsafe() !== undefined);
    return yield* Fiber.join(fiber);
  });

const engine = (kind: LocalEngineKind) =>
  Effect.gen(function* () {
    const list = yield* (yield* LocalEngineManager).list;
    return list.engines.find((entry) => entry.kind === kind)!;
  });

describe("LocalEngineManager", () => {
  it.effect("lists installed engines from probes on loopback only, starting nothing", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const list = yield* (yield* LocalEngineManager).list;
        const byKind = Object.fromEntries(list.engines.map((entry) => [entry.kind, entry]));
        expect(byKind["lm-studio"]).toMatchObject({
          installed: true,
          running: false,
          version: "0.3.15",
        });
        expect(byKind.ollama).toMatchObject({ installed: true, running: false, managed: false });
        expect(byKind["llama-cpp"]).toMatchObject({ installed: true, version: "5123" });
        const platform = yield* HostProcess.Platform;
        const arch = yield* HostProcess.Architecture;
        expect(byKind.mlx!.supported).toBe(platform === "darwin" && arch === "arm64");
        expect(serverStarts(world)).toEqual([]);
        expect(world.requests.length).toBeGreaterThan(0);
        expect(world.requests.every((url) => url.startsWith("http://127.0.0.1:"))).toBe(true);
      }),
    ),
  );

  it.effect(
    "starts llama.cpp with saved settings, registers it, keeps secrets out of logs, and stops it",
    () =>
      withWorld((world) =>
        Effect.gen(function* () {
          const engines = yield* LocalEngineManager;
          yield* engines.saveConfig({
            kind: "llama-cpp",
            launchConfig: {
              port: 8099,
              model: "C:\\models\\q.gguf",
              extraArgs: "--api-key hunter2-secret",
            },
          });
          world.setReply(() => ({ output: "server listening --api-key hunter2-secret" }));
          const started = yield* control("llama-cpp", "start");
          expect(started._tag).toBe("Success");
          expect(serverStarts(world)).toEqual([
            {
              name: "llama-server",
              args: [
                "--host",
                "127.0.0.1",
                "--port",
                "8099",
                "-m",
                "C:\\models\\q.gguf",
                "--api-key",
                "hunter2-secret",
              ],
              env: undefined,
            },
          ]);
          const status = yield* engine("llama-cpp");
          expect(status).toMatchObject({
            managed: true,
            pid: 4242,
            registeredServerId: "local-llama-cpp",
          });
          expect(status.logs.join("\n")).not.toContain("hunter2");
          const servers = (yield* (yield* ServerSettings.ServerSettingsService).getSettings)
            .inferenceServers;
          expect(servers["local-llama-cpp" as InferenceServerId]).toMatchObject({
            baseUrl: "http://127.0.0.1:8099/v1",
            enabled: true,
          });
          expect(world.refreshed).toEqual(["local-llama-cpp"]);

          const stopped = yield* control("llama-cpp", "stop");
          expect(stopped._tag).toBe("Success");
          expect(world.killed).toEqual(["llama-server"]);
          expect((yield* engine("llama-cpp")).managed).toBe(false);
        }),
      ),
  );

  it.effect("reports a server that exits during startup and registers nothing", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        world.setReply((name) =>
          name === "ollama"
            ? {
                exitCode: 1,
                output: "Error: listen tcp 127.0.0.1:11434: bind: address already in use",
              }
            : { exitCode: 0 },
        );
        const result = yield* control("ollama", "start");
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.detail).toContain("address already in use");
        const status = yield* engine("ollama");
        expect(status).toMatchObject({ managed: false, lastError: "Exited with code 1" });
        expect(world.refreshed).toEqual([]);
      }),
    ),
  );

  it.effect("starts and stops LM Studio through lms and loads the saved model", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const engines = yield* LocalEngineManager;
        yield* engines.saveConfig({
          kind: "lm-studio",
          launchConfig: { port: 1235, model: "qwen/qwen3-8b", contextLength: 8192 },
        });
        expect((yield* control("lm-studio", "start"))._tag).toBe("Success");
        expect((yield* control("lm-studio", "stop"))._tag).toBe("Success");
        expect(serverStarts(world).map((entry) => [entry.name, ...entry.args].join(" "))).toEqual([
          "lms server start --port 1235 --bind 127.0.0.1",
          "lms load qwen/qwen3-8b --yes -c 8192",
          "lms server stop",
        ]);
        expect(world.refreshed).toEqual(["local-lm-studio"]);
        // lms leaves the server to LM Studio's own daemon: CMDeck holds no process for it.
        expect(world.killed).toEqual([]);
      }),
    ),
  );

  it.effect("adopts an engine already running elsewhere, reusing its disabled registration", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        world.serving.set(
          "http://127.0.0.1:11434/v1/models",
          JSON.stringify({ data: [{ id: "qwen3:8b" }] }),
        );
        world.serving.set(
          "http://127.0.0.1:11434/api/tags",
          JSON.stringify({ models: [{ name: "qwen3:8b" }, { name: "llama3:8b" }] }),
        );
        world.serving.set(
          "http://127.0.0.1:11434/api/ps",
          JSON.stringify({ models: [{ name: "qwen3:8b" }] }),
        );
        world.serving.set(
          "http://127.0.0.1:11434/api/version",
          JSON.stringify({ version: "0.9.0" }),
        );
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({
          inferenceServers: {
            ["my-ollama" as InferenceServerId]: {
              baseUrl: "http://localhost:11434/v1",
              apiKey: "",
              enabled: false,
            },
          },
        });

        expect((yield* control("ollama", "start"))._tag).toBe("Success");
        expect(serverStarts(world)).toEqual([]);
        const servers = (yield* settings.getSettings).inferenceServers;
        expect(Object.keys(servers)).toEqual(["my-ollama"]);
        expect(servers["my-ollama" as InferenceServerId]!.enabled).toBe(true);
        const status = yield* engine("ollama");
        expect(status).toMatchObject({
          running: true,
          managed: false,
          registeredServerId: "my-ollama",
        });
        expect(status.models).toEqual([
          { id: "qwen3:8b", loaded: true },
          { id: "llama3:8b", loaded: false },
        ]);

        const stop = yield* control("ollama", "stop");
        expect(stop._tag).toBe("Failure");
        if (stop._tag === "Failure") expect(stop.failure.detail).toContain("outside CMDeck");
        // Restart cannot stop it either, so it must not report the external server as restarted.
        const restart = yield* control("ollama", "restart");
        expect(restart._tag).toBe("Failure");
        if (restart._tag === "Failure") expect(restart.failure.detail).toContain("outside CMDeck");
        expect(serverStarts(world)).toEqual([]);
      }),
    ),
  );

  it.effect("does not adopt another service answering on the engine's port", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        // A dev server's SPA fallback answers every path with 200 and HTML.
        world.serving.set("http://127.0.0.1:11434/v1/models", "<!doctype html><html></html>");
        const status = yield* engine("ollama");
        expect(status).toMatchObject({ running: false, portIssue: "otherService", models: [] });
        const start = yield* control("ollama", "start");
        expect(start._tag).toBe("Failure");
        if (start._tag === "Failure") {
          expect(start.failure.detail).toContain("in use by another service");
        }
        expect(serverStarts(world)).toEqual([]);
        expect(world.refreshed).toEqual([]);
      }),
    ),
  );

  it.effect("probes with the registered server's API key and reports a rejected key", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const url = "http://127.0.0.1:8080/v1/models";
        world.serving.set(url, JSON.stringify({ data: [{ id: "q.gguf" }] }));
        world.requiredKeys.set(url, "sk-local");
        const props = "http://127.0.0.1:8080/props";
        world.serving.set(props, JSON.stringify({ default_generation_settings: { n_ctx: 4096 } }));
        world.requiredKeys.set(props, "sk-local");
        const settings = yield* ServerSettings.ServerSettingsService;
        const registerKey = (apiKey: string) =>
          settings.updateSettings({
            inferenceServers: {
              ["my-llama" as InferenceServerId]: {
                baseUrl: "http://127.0.0.1:8080/v1",
                apiKey,
                enabled: true,
              },
            },
          });

        yield* registerKey("sk-local");
        const authorized = yield* engine("llama-cpp");
        expect(authorized).toMatchObject({ running: true, models: [{ id: "q.gguf" }] });
        expect(authorized.portIssue).toBeUndefined();

        yield* registerKey("sk-wrong");
        expect(yield* engine("llama-cpp")).toMatchObject({
          running: true,
          portIssue: "unauthorized",
          models: [],
        });
        const start = yield* control("llama-cpp", "start");
        expect(start._tag).toBe("Failure");
        if (start._tag === "Failure")
          expect(start.failure.detail).toContain("rejected the API key");
        expect(serverStarts(world)).toEqual([]);
      }),
    ),
  );

  it.effect(
    "reports a saved LM Studio model that fails to load, keeping the server registered",
    () =>
      withWorld((world) =>
        Effect.gen(function* () {
          const engines = yield* LocalEngineManager;
          yield* engines.saveConfig({
            kind: "lm-studio",
            launchConfig: { model: "qwen/missing" },
          });
          world.setReply((_name, args) =>
            args[0] === "load"
              ? { exitCode: 1, output: "Error: model qwen/missing not found" }
              : { exitCode: 0 },
          );
          const started = yield* control("lm-studio", "start");
          expect(started._tag).toBe("Failure");
          if (started._tag === "Failure") {
            expect(started.failure.detail).toContain("could not load qwen/missing");
            expect(started.failure.detail).toContain("not found");
          }
          expect(world.refreshed).toEqual(["local-lm-studio"]);
          expect((yield* engine("lm-studio")).lastError).toContain("could not load qwen/missing");
        }),
      ),
  );

  it.effect("does not take another engine on its port for itself", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const engines = yield* LocalEngineManager;
        yield* engines.saveConfig({ kind: "llama-cpp", launchConfig: { port: 11434 } });
        // Ollama answers the OpenAI model list like llama.cpp, but not llama.cpp's /props.
        world.serving.set(
          "http://127.0.0.1:11434/v1/models",
          JSON.stringify({ object: "list", data: [{ id: "smollm:135m" }] }),
        );
        world.serving.set(
          "http://127.0.0.1:11434/api/version",
          JSON.stringify({ version: "0.40.19" }),
        );
        expect(yield* engine("llama-cpp")).toMatchObject({
          running: false,
          portIssue: "otherService",
          models: [],
        });
        expect((yield* engine("ollama")).running).toBe(true);
        const start = yield* control("llama-cpp", "start");
        expect(start._tag).toBe("Failure");
        if (start._tag === "Failure") {
          expect(start.failure.detail).toContain("in use by another service");
        }
        expect(serverStarts(world)).toEqual([]);
        expect(world.refreshed).toEqual([]);
      }),
    ),
  );

  it.effect("finds an engine added to the Windows PATH after the server started", () => {
    let registryPath = "";
    return withWorld((world) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const later = path.join(world.dir, "llama.cpp");
        yield* fs.makeDirectory(later);
        yield* fs.rename(
          path.join(world.dir, "llama-server.exe"),
          path.join(later, "llama-server.exe"),
        );
        registryPath = world.dir;
        expect((yield* engine("llama-cpp")).installed).toBe(false);
        // The user adds the folder to their PATH and presses Refresh.
        registryPath = `${world.dir};${later}`;
        yield* TestClock.adjust("1 minute");
        const found = yield* engine("llama-cpp");
        expect(found.installed).toBe(true);
        expect(found.binaryPath?.toLowerCase()).toBe(
          path.join(later, "llama-server.exe").toLowerCase(),
        );
      }),
    ).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(WindowsShellEnvironment, () => Effect.succeed({ PATH: registryPath })),
    );
  });

  it.effect("pulls an Ollama model in the background on its configured port", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const engines = yield* LocalEngineManager;
        yield* engines.saveConfig({ kind: "ollama", launchConfig: { port: 11500 } });
        const release = yield* Deferred.make<number>();
        const drained = yield* Deferred.make<void>();
        // Ollama redraws every state line in place: up to the first line, column 1, erase each.
        let drawn = 0;
        const frame = (...states: Array<string>) => {
          const up = "\u001b[A".repeat(Math.max(0, drawn - 1));
          drawn = states.length;
          const body = states.map((state) => `${state}\u001b[K`).join("\n");
          return `\u001b[?2026h\u001b[?25l${up}\u001b[1G${body}\u001b[?25h\u001b[?2026l`;
        };
        const layer = "pulling 6a0746a1ec1a";
        const progress = [
          frame("pulling manifest ⠋"),
          frame("pulling manifest ⠙"),
          frame("pulling manifest", `${layer}:  10% 0.4 GB/4.7 GB`),
          frame("pulling manifest", `${layer}:  55% 2.6 GB/4.7 GB`),
          frame("pulling manifest", `${layer}: 100% 4.7 GB/4.7 GB`, "verifying sha256 digest ⠋"),
          frame("pulling manifest", `${layer}: 100% 4.7 GB/4.7 GB`, "verifying sha256 digest"),
          "\n",
        ].join("");
        world.setReply((_name, args) =>
          args[0] === "pull" ? { release, drained, output: progress } : { exitCode: 0 },
        );

        const pulled = yield* engines.model({ kind: "ollama", action: "pull", model: "qwen3:8b" });
        expect(pulled.engine.pulling).toEqual(["qwen3:8b"]);
        const pullStarted = () => serverStarts(world).find((entry) => entry.args[0] === "pull");
        yield* until(() => pullStarted() !== undefined);
        const pull = pullStarted()!;
        expect(pull.args).toEqual(["pull", "qwen3:8b"]);
        expect(pull.env?.OLLAMA_HOST).toBe("127.0.0.1:11500");
        const again = yield* Effect.flip(
          engines.model({ kind: "ollama", action: "pull", model: "qwen3:8b" }),
        );
        expect(again.detail).toContain("already downloading");
        // Progress reaches the logs while the download runs, one line per layer.
        yield* Deferred.await(drained);
        expect((yield* engine("ollama")).logs).toEqual([
          "[cmdeck] pulling qwen3:8b",
          "pulling manifest",
          `${layer}: 100% 4.7 GB/4.7 GB`,
          "verifying sha256 digest",
        ]);

        yield* Deferred.succeed(release, 0);
        let status = yield* engine("ollama");
        for (let step = 0; step < 50 && status.pulling.length > 0; step++) {
          yield* TestClock.adjust("100 millis");
          status = yield* engine("ollama");
        }
        expect(status.pulling).toEqual([]);
        expect(status.logs.at(-1)).toBe("[cmdeck] pulled qwen3:8b");
      }),
    ),
  );

  it.effect("refuses model actions an engine does not offer, before running anything", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const engines = yield* LocalEngineManager;
        const remove = yield* Effect.flip(
          engines.model({ kind: "lm-studio", action: "remove", model: "qwen/qwen3-8b" }),
        );
        expect(remove.detail).toContain("LM Studio removes models in its own app");
        const pull = yield* Effect.flip(
          engines.model({ kind: "llama-cpp", action: "pull", model: "x/y" }),
        );
        expect(pull.detail).toContain("launch settings");
        expect(serverStarts(world)).toEqual([]);
      }),
    ),
  );

  it.effect(
    "unloads only the models CMDeck loaded or used on this engine, leaving other apps'",
    () =>
      withWorld((world) =>
        Effect.gen(function* () {
          const engines = yield* LocalEngineManager;
          yield* engines.saveConfig({ kind: "lm-studio", launchConfig: { model: "launch/model" } });
          world.serving.set(
            "http://127.0.0.1:1234/v1/models",
            JSON.stringify({ data: [{ id: "launch/model" }] }),
          );
          world.serving.set(
            "http://127.0.0.1:1234/api/v0/models",
            JSON.stringify({
              data: ["launch/model", "loaded/here", "used/model", "other/app", "idle/model"].map(
                (id) => ({ id, type: "llm", state: id === "idle/model" ? "not-loaded" : "loaded" }),
              ),
            }),
          );
          yield* engines.model({ kind: "lm-studio", action: "load", model: "loaded/here" });
          world.spawned.length = 0;

          const unloaded = yield* engines.unloadOwn([
            { baseUrl: "http://localhost:1234/v1", model: "used/model" },
            { baseUrl: "http://127.0.0.1:1234/v1", model: "idle/model" },
            // The same id served by another machine, or another port, is not this engine's.
            { baseUrl: "http://192.168.1.20:1234/v1", model: "other/app" },
            { baseUrl: "http://127.0.0.1:11434/v1", model: "other/app" },
          ]);
          expect(unloaded).toEqual(["launch/model", "loaded/here", "used/model"]);
          expect(serverStarts(world).map((entry) => [entry.name, ...entry.args].join(" "))).toEqual(
            ["lms unload launch/model", "lms unload loaded/here", "lms unload used/model"],
          );
        }),
      ),
  );

  it.effect("unloads a model CMDeck used on a registered Unsloth Studio server, with its key", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const engines = yield* LocalEngineManager;
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({
          inferenceServers: {
            [InferenceServerId.make("studio")]: {
              baseUrl: "http://127.0.0.1:8888/v1",
              apiKey: "sk-unsloth-test",
              enabled: true,
            },
            [InferenceServerId.make("other")]: {
              baseUrl: "http://127.0.0.1:9999/v1",
              apiKey: "",
              enabled: true,
            },
          },
        });
        world.snapshots.push(
          {
            id: InferenceServerId.make("studio"),
            displayName: "Unsloth Studio",
            baseUrl: "http://127.0.0.1:8888/v1",
            enabled: true,
            status: "ready",
            checkedAt: null,
            engine: "Unsloth Studio",
            models: [],
          },
          {
            id: InferenceServerId.make("other"),
            displayName: "other",
            baseUrl: "http://127.0.0.1:9999/v1",
            enabled: true,
            status: "ready",
            checkedAt: null,
            engine: "llama.cpp",
            models: [],
          },
        );
        const resident = "http://127.0.0.1:8888/api/inference/loaded-models";
        world.serving.set(
          resident,
          JSON.stringify({
            object: "list",
            data: [{ id: "unsloth/Qwen3-8B-GGUF", owned_by: "unsloth-studio", loaded: true }],
          }),
        );
        world.requiredKeys.set(resident, "sk-unsloth-test");
        world.serving.set("http://127.0.0.1:8888/models/unload", "{}");
        world.requiredKeys.set("http://127.0.0.1:8888/models/unload", "sk-unsloth-test");
        world.serving.set("http://127.0.0.1:9999/models/unload", "{}");

        const unloaded = yield* engines.unloadOwn([
          { baseUrl: "http://127.0.0.1:8888/v1", model: "unsloth/Qwen3-8B-GGUF" },
          // Not loaded in Studio now, and a server that is not Studio: neither is asked to unload.
          { baseUrl: "http://127.0.0.1:8888/v1", model: "unsloth/gemma-3-27b-it-GGUF" },
          { baseUrl: "http://127.0.0.1:9999/v1", model: "unsloth/Qwen3-8B-GGUF" },
        ]);
        expect(unloaded).toEqual(["unsloth/Qwen3-8B-GGUF"]);
        expect(world.requests.filter((url) => url.endsWith("/models/unload"))).toEqual([
          "http://127.0.0.1:8888/models/unload",
        ]);
      }),
    ),
  );
  describe("Unsloth Studio", () => {
    // Captured from Unsloth Studio on Windows (2026-12-04), its root id and owner token hash left out.
    const STUDIO_HEALTH = JSON.stringify({
      status: "healthy",
      timestamp: "2026-12-04T18:05:16.203511",
      service: "Unsloth UI Backend",
      chat_only: false,
      desktop_protocol_version: 1,
      desktop_manageability_version: 2,
      supports_desktop_auth: true,
      supports_desktop_backend_ownership: true,
      native_path_leases_supported: true,
      hf_endpoint: "https://huggingface.co",
      hf_datasets_server: "https://datasets-server.huggingface.co",
      hub_source: "huggingface",
      hub_proxy: null,
      datasets_server_proxy: null,
      desktop_owner: { kind: "tauri" },
    });
    const STUDIO = "http://127.0.0.1:8888";
    const KEY = "sk-unsloth-test";
    const serveStudio = (world: World) => {
      world.serving.set(`${STUDIO}/api/health`, STUDIO_HEALTH);
      world.serving.set(
        `${STUDIO}/v1/models`,
        JSON.stringify({
          object: "list",
          data: [
            { id: "unsloth/gemma-3-27b-it-GGUF", owned_by: "unsloth-studio", loaded: true },
            { id: "unsloth/Qwen3-8B-GGUF", owned_by: "unsloth-studio", loaded: false },
            { id: "unsloth/orpheus-3b", owned_by: "unsloth-studio", task: "text-to-speech" },
          ],
        }),
      );
      world.requiredKeys.set(`${STUDIO}/v1/models`, KEY);
      for (const action of ["load", "unload"]) {
        world.serving.set(`${STUDIO}/models/${action}`, "{}");
        world.requiredKeys.set(`${STUDIO}/models/${action}`, KEY);
      }
    };
    // Only the files the test made, never the real Windows PATH.
    const isolated = <A, E, R>(effect: Effect.Effect<A, E, R>, dir: () => string) =>
      effect.pipe(
        Effect.provideService(WindowsShellEnvironment, () => Effect.succeed({ PATH: dir() })),
      );

    it.effect(
      "is installed when its launcher is in Studio's install folder, and not otherwise",
      () => {
        let dir = "";
        return isolated(
          withWorld((world) =>
            Effect.gen(function* () {
              dir = world.dir;
              expect(yield* engine("unsloth-studio")).toMatchObject({
                installed: false,
                running: false,
                models: [],
              });
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const platform = yield* HostProcess.Platform;
              const bin =
                platform === "win32"
                  ? path.join(world.dir, ".unsloth", "studio", "bin")
                  : path.join(world.dir, ".unsloth", "studio", "unsloth_studio", "bin");
              yield* fs.makeDirectory(bin, { recursive: true });
              const launcher = path.join(bin, platform === "win32" ? "unsloth.exe" : "unsloth");
              yield* fs.writeFileString(launcher, "");
              yield* fs.chmod(launcher, 0o755);
              const found = yield* engine("unsloth-studio");
              expect(found).toMatchObject({ installed: true, running: false });
              expect(found.binaryPath?.toLowerCase()).toBe(launcher.toLowerCase());
            }),
          ),
          () => dir,
        );
      },
    );

    it.effect(
      "knows a running Studio by its health check before it has a key, and never registers it itself",
      () => {
        let dir = "";
        return isolated(
          withWorld((world) =>
            Effect.gen(function* () {
              dir = world.dir;
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const launcher = path.join(
                world.dir,
                (yield* HostProcess.Platform) === "win32" ? "unsloth.exe" : "unsloth",
              );
              yield* fs.writeFileString(launcher, "");
              yield* fs.chmod(launcher, 0o755);
              serveStudio(world);
              const status = yield* engine("unsloth-studio");
              expect(status).toMatchObject({
                running: true,
                portIssue: "unauthorized",
                models: [],
              });
              expect(status.registeredServerId).toBeUndefined();
              const started = yield* control("unsloth-studio", "start");
              expect(started._tag).toBe("Failure");
              if (started._tag === "Failure") {
                expect(started.failure.detail).toContain(
                  "Add it as an inference server with its API key",
                );
              }
              const load = yield* Effect.result(
                (yield* LocalEngineManager).model({
                  kind: "unsloth-studio",
                  action: "load",
                  model: "unsloth/Qwen3-8B-GGUF",
                }),
              );
              expect(load._tag).toBe("Failure");
              expect(world.requests.filter((url) => url.includes("/models/"))).toEqual([]);
              expect(serverStarts(world)).toEqual([]);
              expect(world.refreshed).toEqual([]);
              const servers = (yield* (yield* ServerSettings.ServerSettingsService).getSettings)
                .inferenceServers;
              expect(servers).toEqual({});
            }),
          ),
          () => dir,
        );
      },
    );

    it.effect("does not take another service on port 8888 for Studio", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          world.serving.set(`${STUDIO}/api/health`, JSON.stringify({ status: "ok" }));
          // A keyed model server whose 401 alone would read as a Studio waiting for its key.
          world.serving.set(`${STUDIO}/v1/models`, JSON.stringify({ object: "list", data: [] }));
          world.requiredKeys.set(`${STUDIO}/v1/models`, KEY);
          expect(yield* engine("unsloth-studio")).toMatchObject({
            running: false,
            portIssue: "otherService",
          });
        }),
      ),
    );

    const registerStudio = ServerSettings.ServerSettingsService.pipe(
      Effect.flatMap((settings) =>
        settings.updateSettings({
          inferenceServers: {
            [InferenceServerId.make("unsloth-studio")]: {
              displayName: "Unsloth Studio",
              baseUrl: `${STUDIO}/v1`,
              apiKey: KEY,
              enabled: true,
            },
          },
        }),
      ),
    );

    it.effect(
      "lists Studio's chat models and loads and unloads them with its server's key, without its launcher",
      () => {
        let dir = "";
        return isolated(
          withWorld((world) =>
            Effect.gen(function* () {
              dir = world.dir;
              serveStudio(world);
              yield* registerStudio;
              const status = yield* engine("unsloth-studio");
              expect(status).toMatchObject({
                installed: false,
                running: true,
                registeredServerId: "unsloth-studio",
                models: [
                  { id: "unsloth/gemma-3-27b-it-GGUF", loaded: true },
                  { id: "unsloth/Qwen3-8B-GGUF", loaded: false },
                ],
              });
              expect(status.portIssue).toBeUndefined();
              const engines = yield* LocalEngineManager;
              yield* engines.model({
                kind: "unsloth-studio",
                action: "load",
                model: "unsloth/Qwen3-8B-GGUF",
              });
              yield* engines.model({
                kind: "unsloth-studio",
                action: "unload",
                model: "unsloth/gemma-3-27b-it-GGUF",
              });
              // The key is required on both endpoints, so the two calls succeeding proves it was sent.
              expect(world.requests.filter((url) => url.includes("/models/"))).toEqual([
                `${STUDIO}/models/load`,
                `${STUDIO}/models/unload`,
              ]);
              expect(serverStarts(world)).toEqual([]);
            }),
          ),
          () => dir,
        );
      },
    );

    it.effect(
      "refuses to load a model Studio has not downloaded, so a Load never downloads one",
      () =>
        withWorld((world) =>
          Effect.gen(function* () {
            serveStudio(world);
            yield* registerStudio;
            const load = yield* Effect.result(
              (yield* LocalEngineManager).model({
                kind: "unsloth-studio",
                action: "load",
                model: "unsloth/DeepSeek-V4-GGUF",
              }),
            );
            expect(load._tag).toBe("Failure");
            if (load._tag === "Failure") expect(load.failure.detail).toContain("not downloaded");
            expect(world.requests.filter((url) => url.includes("/models/"))).toEqual([]);
          }),
        ),
    );

    it.effect("unloads a used Studio model once, though both its card and its server know it", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          serveStudio(world);
          yield* registerStudio;
          world.snapshots.push({
            id: InferenceServerId.make("unsloth-studio"),
            displayName: "Unsloth Studio",
            baseUrl: `${STUDIO}/v1`,
            enabled: true,
            status: "ready",
            checkedAt: null,
            engine: "Unsloth Studio",
            models: [],
          });
          const resident = `${STUDIO}/api/inference/loaded-models`;
          world.serving.set(
            resident,
            JSON.stringify({
              object: "list",
              data: [
                { id: "unsloth/gemma-3-27b-it-GGUF", owned_by: "unsloth-studio", loaded: true },
              ],
            }),
          );
          world.requiredKeys.set(resident, KEY);
          const unloaded = yield* (yield* LocalEngineManager).unloadOwn([
            { baseUrl: `${STUDIO}/v1`, model: "unsloth/gemma-3-27b-it-GGUF" },
          ]);
          expect(unloaded).toEqual(["unsloth/gemma-3-27b-it-GGUF"]);
          expect(world.requests.filter((url) => url.endsWith("/models/unload"))).toHaveLength(1);
        }),
      ),
    );

    it.effect(
      "stops only the Studio process it started, never every Studio through its CLI",
      () => {
        let dir = "";
        return isolated(
          withWorld((world) =>
            Effect.gen(function* () {
              dir = world.dir;
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const launcher = path.join(
                world.dir,
                (yield* HostProcess.Platform) === "win32" ? "unsloth.exe" : "unsloth",
              );
              yield* fs.writeFileString(launcher, "");
              yield* fs.chmod(launcher, 0o755);
              yield* (yield* LocalEngineManager).saveConfig({
                kind: "unsloth-studio",
                launchConfig: { host: "0.0.0.0" },
              });
              world.setReply(() => ({}));
              expect((yield* control("unsloth-studio", "start"))._tag).toBe("Success");
              // Studio's own LAN bind asks for an admin password, which a headless start skips.
              expect(serverStarts(world).map((entry) => entry.args)).toEqual([
                ["studio", "--host", "127.0.0.1", "--port", "8888"],
              ]);
              expect((yield* engine("unsloth-studio")).managed).toBe(true);
              expect((yield* control("unsloth-studio", "stop"))._tag).toBe("Success");
              expect(serverStarts(world)).toHaveLength(1);
              expect(world.killed).toEqual(["unsloth"]);
            }),
          ),
          () => dir,
        );
      },
    );
  });
});
