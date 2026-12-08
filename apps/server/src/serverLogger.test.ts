import * as NodePath from "@effect/platform-node/NodePath";
import { describe, it } from "@effect/vitest";
import * as NodeOS from "node:os";
import * as NodeUtil from "node:util";
import { assert } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerConfig from "./config.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as ServerLogger from "./serverLogger.ts";
import { openStartupBrowser } from "./serverRuntimeStartup.ts";

const layerConfig = (overrides: Partial<ServerConfig.ServerConfig["Service"]> = {}) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const baseDir = path.join(NodeOS.tmpdir(), "t3-server-logger-test");
      const derivedPaths = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
      return ServerConfig.make({
        logLevel: "Info",
        cwd: baseDir,
        baseDir,
        ...derivedPaths,
        mode: "web",
        autoBootstrapProjectFromCwd: false,
        logWebSocketEvents: false,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
        port: 0,
        host: undefined,
        desktopBootstrapToken: undefined,
        desktopTelemetryFd: undefined,
        desktopTelemetryControlFd: undefined,
        resourceMonitorPath: undefined,
        staticDir: undefined,
        devUrl: undefined,
        devAllowedOrigins: [],
        noBrowser: false,
        startupPresentation: "browser",
        ...overrides,
      });
    }),
  ).pipe(Layer.provide(NodePath.layer));

const printThroughConsole = (fields: object) =>
  Effect.gen(function* () {
    const printed: Array<string> = [];
    const testConsole = {
      ...globalThis.console,
      log: (...args: ReadonlyArray<unknown>) => {
        printed.push(NodeUtil.format(...args));
      },
    } satisfies Console.Console;
    yield* Effect.logWarning("pull request watch check failed", fields).pipe(
      Effect.provide(ServerLogger.layer.pipe(Layer.provide(layerConfig({})))),
      Effect.provideService(Console.Console, testConsole),
    );
    return printed.join("\n");
  });

describe("ServerLoggerLive", () => {
  it.effect("keeps a known token out of fields, causes and annotations", () =>
    Effect.gen(function* () {
      // Assembled at runtime so secret scanners do not flag the test.
      const token = ["gh", "p_", "aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0z12345"].join("");
      const output = yield* printThroughConsole({
        detail: `pushed with ${token}`,
        cause: Cause.fail(new Error(`git failed: https://x:${token}@github.com`)),
      }).pipe(Effect.annotateLogs("auth", `Bearer ${token}`));

      assert.notInclude(output, token.slice(4));
      assert.include(output, "detail: 'pushed with [redacted]'");
    }),
  );

  describe("startup pairing URL", () => {
    const pairingToken = "PAIRTOKEN7Q4K9";
    const pairingUrl = `http://localhost:3773/pair#token=${pairingToken}`;

    it.effect("prints the pairing URL and opens the browser on the server's own URL", () =>
      Effect.gen(function* () {
        const launched: Array<string> = [];
        yield* openStartupBrowser.pipe(
          Effect.provide(
            Layer.mergeAll(
              layerConfig({ host: "localhost", port: 3773 }),
              Layer.mock(EnvironmentAuth.EnvironmentAuth)({
                issueStartupPairingUrl: (baseUrl) =>
                  Effect.succeed(`${baseUrl}/pair#token=${pairingToken}`),
              }),
              Layer.mock(ExternalLauncher.ExternalLauncher)({
                launchBrowser: (target) => Effect.sync(() => void launched.push(target)),
              }),
            ),
          ),
        );

        // Another OS account can read a launcher's command line, so the token stays off it.
        assert.deepStrictEqual(launched, ["http://localhost:3773"]);
        const printed = (yield* TestConsole.logLines).map((line) =>
          Array.isArray(line) ? line.join(" ") : String(line),
        );
        assert.isTrue(printed.some((line) => line.includes(`pairingUrl: ${pairingUrl}`)));
      }).pipe(Effect.provide(TestConsole.layer)),
    );
  });
});
