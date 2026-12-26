// oxlint-disable effecttsgo/node-builtin-import -- Reads the real CLI's stderr through a subprocess and stands in for the running server over HTTP.
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../../serverRuntimeState.ts";
import * as CliSignIn from "./CliSignIn.ts";
import * as SecretsKey from "./SecretsKey.ts";

/** A data folder the desktop app keyed, with a server answering as its running backend. */
const desktopHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cmdeck-cli-user-errors-" });
  const keysDir = path.join(baseDir, SecretsKey.KEYS_DIR_NAME);
  yield* fs.makeDirectory(keysDir, { recursive: true });
  yield* fs.writeFileString(path.join(keysDir, SecretsKey.DESKTOP_KEY_FILE), "wrapped");
  const server = yield* Effect.acquireRelease(
    Effect.callback<NodeHttp.Server>((resume) => {
      const created = NodeHttp.createServer((request, response) => {
        // Every authenticated call: the published session was revoked.
        if (request.method === "POST") {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              _tag: "EnvironmentAuthInvalidError",
              code: "auth_invalid",
              reason: "invalid_credential",
              traceId: "trace",
            }),
          );
          return;
        }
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
      });
      created.listen(0, "127.0.0.1", () => resume(Effect.succeed(created)));
    }),
    (created) => Effect.sync(() => created.close()),
  );
  const address = server.address();
  assert(address !== null && typeof address !== "string");
  yield* persistServerRuntimeState({
    path: path.join(baseDir, "userdata", "server-runtime.json"),
    state: yield* makePersistedServerRuntimeState({
      config: { host: "127.0.0.1", devUrl: undefined },
      port: address.port,
    }),
  });
  return { baseDir, origin: `http://127.0.0.1:${address.port}`, keysDir };
});

const runCli = Effect.fn("runCli")(function* (args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [
      NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
      ...args,
    ]),
  );
  const { stdout, stderr, exitCode } = yield* Effect.all(
    {
      stdout: child.stdout.pipe(Stream.decodeText(), Stream.mkString),
      stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      exitCode: child.exitCode,
    },
    { concurrency: "unbounded" },
  );
  return { stdout, stderr, exitCode: Number(exitCode) };
});

const assertMessageOnly = (
  result: { stdout: string; stderr: string; exitCode: number },
  expected: string,
) => {
  const output = `${result.stdout}${result.stderr}`;
  assert.notStrictEqual(result.exitCode, 0, output);
  assert.include(result.stderr, expected, output);
  // The runtime logs an unreported failure with its stack, on stdout.
  assert.notMatch(output, /^\s+at /m, "printed a stack trace");
};

it.live("cmdeck pair --ttl prints the desktop refusal without a stack trace", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { baseDir, origin, keysDir } = yield* desktopHome;
    yield* fs.writeFileString(
      path.join(keysDir, CliSignIn.SESSION_FILE),
      JSON.stringify({
        sessionId: "mcp",
        token: "mcp-token",
        origin,
        pairing: { sessionId: "pair", token: "pair-token" },
      }),
    );
    const result = yield* runCli(["pair", "--base-dir", baseDir, "--ttl", "1m"]);
    assertMessageOnly(result, "`cmdeck pair` cannot set --ttl");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("cmdeck pair with no running server prints its hint without a stack trace", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cmdeck-cli-no-server-" });
    const keysDir = path.join(baseDir, SecretsKey.KEYS_DIR_NAME);
    yield* fs.makeDirectory(keysDir, { recursive: true });
    yield* fs.writeFileString(path.join(keysDir, SecretsKey.DESKTOP_KEY_FILE), "wrapped");
    const result = yield* runCli(["pair", "--base-dir", baseDir]);
    assertMessageOnly(result, "No running CMDeck server found.");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a thread command the desktop key keeps out prints the key error without a trace", () =>
  Effect.gen(function* () {
    const { baseDir } = yield* desktopHome;
    const result = yield* runCli(["thread", "list", "--base-dir", baseDir]);
    assertMessageOnly(result, "Start CMDeck desktop for this data folder");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const REVOKED = "CMDeck's CLI session for this machine was revoked; restart CMDeck to restore it.";

const publishSession = Effect.fn("publishSession")(function* (keysDir: string, origin: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.writeFileString(
    path.join(keysDir, CliSignIn.SESSION_FILE),
    JSON.stringify({
      sessionId: "mcp",
      token: "mcp-token",
      origin,
      pairing: { sessionId: "pair", token: "pair-token" },
    }),
  );
});

it.live("cmdeck pair with a revoked published session says to restart CMDeck", () =>
  Effect.gen(function* () {
    const { baseDir, origin, keysDir } = yield* desktopHome;
    yield* publishSession(keysDir, origin);
    const result = yield* runCli(["pair", "--base-dir", baseDir]);
    assertMessageOnly(result, REVOKED);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a thread command with a revoked published session says to restart CMDeck", () =>
  Effect.gen(function* () {
    const { baseDir, origin, keysDir } = yield* desktopHome;
    yield* publishSession(keysDir, origin);
    const result = yield* runCli(["thread", "list", "--base-dir", baseDir]);
    assertMessageOnly(result, REVOKED);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
