// oxlint-disable effecttsgo/node-builtin-import -- stands in for the running server over real HTTP.
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServer from "effect/http/HttpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as NetAddress from "effect/net/NetAddress";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";
import { vi } from "vite-plus/test";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerE2eeIdentity from "../../auth/ServerE2eeIdentity.ts";
import { pairCommand } from "../../cli/pair.ts";
import { workflowCommand } from "../../cli/workflow.ts";
import * as ServerConfig from "../../config.ts";
import * as McpBridge from "../../mcp/AcpMcpStdioBridge.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../../serverRuntimeState.ts";
import * as CliSignIn from "./CliSignIn.ts";
import * as PublishedCliSessions from "./publishedCliSessions.ts";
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
    const published = { sessionId: "published-session", token: "published-token" };
    // `server-runtime.json` names port 3773; only the address beside the token counts.
    yield* fs.writeFileString(
      sessionFile,
      JSON.stringify({ ...published, origin: "http://127.0.0.1:4999" }),
    );
    const calls: Array<{ endpoint: string; authorization: string | undefined }> = [];
    using _session = vi.spyOn(McpBridge, "mcpToolSession").mockImplementation((input) => {
      calls.push({ endpoint: input.endpoint, authorization: input.authorization });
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
    assert.deepStrictEqual(calls, [
      { endpoint: "http://127.0.0.1:4999/mcp", authorization: "Bearer published-token" },
    ]);

    // An older backend published no address, so its token goes nowhere.
    yield* fs.writeFileString(sessionFile, JSON.stringify(published));
    assert.strictEqual((yield* Effect.flip(start))._tag, "SecretsKeyError");
    assert.strictEqual(calls.length, 1);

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
      JSON.stringify({
        sessionId: "crashed-session",
        token: "old-token",
        pairing: { sessionId: "crashed-pairing", token: "old-pairing-token" },
      }),
    );
    const revoked: Array<string> = [];
    const auth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      issueMcpClientSession: (input) =>
        Effect.map(DateTime.now, (expiresAt) => {
          assert.strictEqual(input.access, "full-access");
          return { sessionId: AuthSessionId.make("cli-session"), token: "new-token", expiresAt };
        }),
      issueSession: (input) =>
        Effect.map(DateTime.now, (expiresAt) => {
          assert.deepStrictEqual(input?.scopes, AuthStandardClientScopes);
          return {
            sessionId: AuthSessionId.make("pair-session"),
            token: "pair-token",
            method: "bearer-access-token" as const,
            scopes: AuthStandardClientScopes,
            subject: "cli",
            client: { deviceType: "bot" as const },
            expiresAt,
          };
        }),
      revokeSession: (sessionId) => Effect.sync(() => (revoked.push(sessionId), true)),
    });
    const backend = (desktopKey: boolean) =>
      CliSignIn.layer.pipe(
        Layer.provide(auth),
        Layer.provide(
          Layer.succeed(
            HttpServer.HttpServer,
            HttpServer.HttpServer.of({
              address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43_123),
              serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
            }),
          ),
        ),
        Layer.provide(
          Layer.mock(ServerE2eeIdentity.ServerE2eeIdentity)({
            getDescriptor: Effect.succeed({ publicKeyBase64Url: "server-key", fingerprint: "fp" }),
          }),
        ),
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
        assert.deepStrictEqual(revoked, ["crashed-session", "crashed-pairing"]);
        assert.deepStrictEqual(JSON.parse(yield* fs.readFileString(sessionFile)), {
          sessionId: "cli-session",
          token: "new-token",
          origin: "http://127.0.0.1:43123",
          pairing: { sessionId: "pair-session", token: "pair-token" },
          identityKey: "server-key",
        });
        // Sharing & access marks both as the CLI's.
        for (const id of ["cli-session", "pair-session"]) {
          assert.deepStrictEqual(PublishedCliSessions.flag(AuthSessionId.make(id)), {
            publishedForCli: true,
          });
        }
      }),
    );
    assert.deepStrictEqual(PublishedCliSessions.flag(AuthSessionId.make("cli-session")), {});
    assert.sameMembers(revoked, [
      "crashed-session",
      "crashed-pairing",
      "cli-session",
      "pair-session",
    ]);
    assert.isFalse(yield* fs.exists(sessionFile));

    // An overlapping restart published the next backend's file before this one stopped: keep it.
    const next = JSON.stringify({ sessionId: "next-session", token: "next", origin: "http://x" });
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(backend(true));
        yield* fs.writeFileString(sessionFile, next);
      }),
    );
    assert.strictEqual(yield* fs.readFileString(sessionFile), next);
    yield* fs.remove(sessionFile);

    // A backend that opens its own key file publishes nothing: the CLI can sign itself in.
    yield* Effect.scoped(Layer.build(backend(false)));
    assert.isFalse(yield* fs.exists(sessionFile));
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.effect("cmdeck pair mints its link through the running desktop server", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { baseDir, sessionFile } = yield* desktopHome;
    const requests: Array<{ authorization: string | undefined; body: unknown }> = [];
    const decoyRequests: Array<string | undefined> = [];
    const listen = (handler: NodeHttp.RequestListener) =>
      Effect.acquireRelease(
        Effect.callback<NodeHttp.Server>((resume) => {
          const created = NodeHttp.createServer(handler);
          created.listen(0, "127.0.0.1", () => resume(Effect.succeed(created)));
        }),
        (created) => Effect.sync(() => created.close()),
      ).pipe(
        Effect.map((server) => {
          const address = server.address();
          return typeof address === "object" && address !== null ? address.port : 0;
        }),
      );
    // A process that can write `userdata` pointed `server-runtime.json` at a port it owns. It
    // answers the probe like a CMDeck server and records anything else sent to it.
    const decoyPort = yield* listen((request, response) => {
      if (request.url === "/.well-known/t3/environment") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            environmentId: "desktop",
            label: "desktop",
            platform: { os: "windows", arch: "x64" },
            serverVersion: "0.0.1",
            orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
            capabilities: { repositoryIdentity: true },
          }),
        );
        return;
      }
      decoyRequests.push(request.url);
      response.writeHead(404).end();
    });
    // The running server, at the address it published beside its sign-in.
    const port = yield* listen((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += String(chunk)));
      request.on("end", () => {
        requests.push({ authorization: request.headers.authorization, body: JSON.parse(body) });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            id: "link-1",
            credential: "PAIRCODE2345",
            expiresAt: "2026-12-01T00:00:00.000Z",
          }),
        );
      });
    });
    yield* persistServerRuntimeState({
      path: path.join(baseDir, "userdata", "server-runtime.json"),
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: decoyPort,
      }),
    });
    yield* fs.writeFileString(
      path.join(baseDir, "userdata", "settings.json"),
      JSON.stringify({ e2eeMode: "prefer" }),
    );
    const published = {
      sessionId: "mcp",
      token: "mcp-token",
      origin: `http://127.0.0.1:${port}`,
      identityKey: "server-key",
    };
    yield* fs.writeFileString(
      sessionFile,
      JSON.stringify({ ...published, pairing: { sessionId: "pair", token: "pair-token" } }),
    );
    const pair = (...args: ReadonlyArray<string>) =>
      Command.runWith(pairCommand, { version: "0.0.0" })(["--base-dir", baseDir, ...args]);

    yield* pair("--scope", "access:read", "--label", "phone");
    assert.deepStrictEqual(requests, [
      {
        authorization: "Bearer pair-token",
        body: { scopes: ["access:read"], label: "phone" },
      },
    ]);
    assert.deepStrictEqual(decoyRequests, []);
    const output = (yield* TestConsole.logLines).join("\n");
    assert.include(output, "#token=PAIRCODE2345");
    assert.include(output, "server-key");

    // The server takes no TTL, so a link cannot quietly outlive the one asked for.
    const ttl = yield* Effect.flip(pair("--ttl", "1m"));
    assert.include(ttl.message, "--ttl");
    assert.strictEqual(requests.length, 1);

    // With E2EE on, a link without the server's key would not pin it.
    yield* fs.writeFileString(
      sessionFile,
      JSON.stringify({
        sessionId: "mcp",
        token: "mcp-token",
        origin: published.origin,
        pairing: { sessionId: "pair", token: "pair-token" },
      }),
    );
    const unpinned = yield* Effect.flip(pair());
    assert.include(unpinned.message, "no E2EE key");

    // An older backend published no address: the token goes nowhere.
    const sent = requests.length;
    yield* fs.writeFileString(
      sessionFile,
      JSON.stringify({
        sessionId: "mcp",
        token: "mcp-token",
        pairing: { sessionId: "pair", token: "pair-token" },
      }),
    );
    assert.include((yield* Effect.flip(pair())).message, "left no sign-in");
    assert.strictEqual(requests.length, sent);
    assert.deepStrictEqual(decoyRequests, []);

    // An older backend published no pairing session: name the Settings path instead.
    yield* fs.writeFileString(sessionFile, JSON.stringify(published));
    const older = yield* Effect.flip(pair());
    assert.include(older.message, "Settings > Sharing & access > Create link");
  }).pipe(
    Effect.scoped,
    Effect.provideService(HostProcess.Environment, {}),
    // Real HTTP, but only to the two loopback servers above.
    Effect.provide(Layer.mergeAll(platform, TestConsole.layer, FetchHttpClient.layer)),
  ),
);
