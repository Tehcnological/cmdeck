import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { vi } from "vite-plus/test";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { workflowCommand } from "../../cli/workflow.ts";
import * as ServerConfig from "../../config.ts";
import * as McpBridge from "../../mcp/AcpMcpStdioBridge.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../../serverRuntimeState.ts";
import * as CliSignIn from "./CliSignIn.ts";
import * as SecretsKey from "./SecretsKey.ts";

const platform = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_PORT: "3773" } })),
);

const run = {
  runId: "run-1",
  workflow: "code-review",
  version: 1,
  title: "review pr-5",
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
  endedAt: null,
};

/** A data folder the desktop app keyed, with its backend running. */
const desktopHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cmdeck-cli-sign-in-" });
  const keysDir = path.join(baseDir, SecretsKey.KEYS_DIR_NAME);
  yield* fs.makeDirectory(keysDir, { recursive: true });
  yield* fs.writeFileString(path.join(keysDir, SecretsKey.DESKTOP_KEY_FILE), "wrapped");
  yield* persistServerRuntimeState({
    path: path.join(baseDir, "userdata", "server-runtime.json"),
    state: yield* makePersistedServerRuntimeState({
      config: { host: "127.0.0.1", devUrl: undefined },
      port: 3_773,
    }),
  });
  return { baseDir, sessionFile: path.join(keysDir, CliSignIn.SESSION_FILE) };
});

it.effect("a CLI command signs in with the session the desktop backend published", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { baseDir, sessionFile } = yield* desktopHome;
    yield* fs.writeFileString(
      sessionFile,
      JSON.stringify({ sessionId: "published-session", token: "published-token" }),
    );
    const authorizations: Array<string | undefined> = [];
    using _session = vi.spyOn(McpBridge, "mcpToolSession").mockImplementation((input) => {
      authorizations.push(input.authorization);
      return Effect.succeed({
        call: () => Effect.succeed({ structuredContent: { run, steps: [] } }),
      });
    });
    const start = Command.runWith(workflowCommand, { version: "0.0.0" })([
      "start",
      "code-review",
      "--key",
      "pr-5",
      "--base-dir",
      baseDir,
    ]);

    yield* start;
    assert.deepStrictEqual(authorizations, ["Bearer published-token"]);

    // Without a published session it still says why it cannot sign in.
    yield* fs.remove(sessionFile);
    const error = yield* Effect.flip(start);
    assert.strictEqual(error._tag, "SecretsKeyError");
  }).pipe(
    Effect.scoped,
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provide(Layer.merge(platform, TestConsole.layer)),
  ),
);

it.effect("a desktop backend publishes one session for its lifetime and revokes it after", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { baseDir, sessionFile } = yield* desktopHome;
    // A backend that crashed left this behind.
    yield* fs.writeFileString(
      sessionFile,
      JSON.stringify({ sessionId: "crashed-session", token: "old-token" }),
    );
    const revoked: Array<string> = [];
    const auth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      issueMcpClientSession: (input) =>
        Effect.map(DateTime.now, (expiresAt) => {
          assert.strictEqual(input.access, "full-access");
          return { sessionId: AuthSessionId.make("cli-session"), token: "new-token", expiresAt };
        }),
      revokeSession: (sessionId) => Effect.sync(() => (revoked.push(sessionId), true)),
    });
    const backend = (desktopKey: boolean) =>
      CliSignIn.layer.pipe(
        Layer.provide(auth),
        Layer.provide(
          Layer.effect(
            ServerConfig.ServerConfig,
            Effect.map(ServerConfig.ServerConfig, (config) =>
              desktopKey ? { ...config, cmdeckSecretsKey: Redacted.make("key") } : config,
            ),
          ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir))),
        ),
      );

    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(backend(true));
        assert.deepStrictEqual(revoked, ["crashed-session"]);
        assert.deepStrictEqual(JSON.parse(yield* fs.readFileString(sessionFile)), {
          sessionId: "cli-session",
          token: "new-token",
        });
      }),
    );
    assert.deepStrictEqual(revoked, ["crashed-session", "cli-session"]);
    assert.isFalse(yield* fs.exists(sessionFile));

    // A backend that opens its own key file publishes nothing: the CLI can sign itself in.
    yield* Effect.scoped(Layer.build(backend(false)));
    assert.isFalse(yield* fs.exists(sessionFile));
  }).pipe(Effect.scoped, Effect.provide(platform)),
);
