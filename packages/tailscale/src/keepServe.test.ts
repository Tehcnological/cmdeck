import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";

import { keepTailscaleServe } from "./keepServe.ts";

const encoder = new TextEncoder();

const tailscaleStatusJson = `{"Self":{"DNSName":"desktop.tail.ts.net.","TailscaleIPs":["100.100.100.100","fd7a:115c:a1e0::1","192.168.1.20"]}}`;

function mockHandle(result: { stdout?: string; stderr?: string; code?: number }) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(encoder.encode(result.stdout ?? "")),
    stderr: Stream.make(encoder.encode(result.stderr ?? "")),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

describe("keepTailscaleServe", () => {
  // What `tailscale.exe serve status --json` prints on Windows while a server holds port 443.
  const serveStatusProxyingTo = (port: number) =>
    JSON.stringify(
      {
        TCP: { "443": { HTTPS: true } },
        Web: {
          "desktop.tail.ts.net:443": {
            Handlers: { "/": { Proxy: `http://127.0.0.1:${String(port)}` } },
          },
        },
      },
      null,
      2,
    );
  const isServeStatus = (args: ReadonlyArray<string>) => args.join(" ") === "serve status --json";

  function layerWindowsTailscale(
    spawn: (args: ReadonlyArray<string>) => Effect.Effect<ReturnType<typeof mockHandle>>,
    listening: ReadonlySet<number> = new Set(),
  ) {
    return Layer.mergeAll(
      Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) =>
          spawn((command as unknown as { readonly args: ReadonlyArray<string> }).args),
        ),
      ),
      Layer.succeed(HostProcess.Platform, "win32"),
      Layer.mock(NetService.NetService, {
        hasListenerOnHost: (port) => Effect.succeed(listening.has(port)),
      }),
    );
  }

  it.effect("checks who holds the Serve port again before retrying a failed claim", () => {
    let serveStatus = "{}";
    const changes: Array<string> = [];
    const layer = layerWindowsTailscale(
      (args) => {
        if (args[0] === "status")
          return Effect.succeed(mockHandle({ stdout: tailscaleStatusJson }));
        if (isServeStatus(args)) return Effect.succeed(mockHandle({ stdout: serveStatus }));
        changes.push(args.join(" "));
        if (changes.length > 1) return Effect.succeed(mockHandle({}));
        // Another server on this machine takes the port while this one waits to retry.
        serveStatus = serveStatusProxyingTo(3783);
        return Effect.succeed(
          mockHandle({
            code: 1,
            stderr:
              'error: Post "http://local-tailscaled.sock/localapi/v0/serve-config": context deadline exceeded\r\n',
          }),
        );
      },
      new Set([3783]),
    );

    return Effect.gen(function* () {
      yield* keepTailscaleServe({ localHost: "127.0.0.1", localPort: 3773, servePort: 443 });
      yield* TestClock.adjust(Duration.minutes(2));
    }).pipe(
      Effect.scoped,
      // Neither the retry nor the shutdown cleanup touches the other server's route.
      Effect.andThen(
        Effect.sync(() =>
          assert.deepEqual(changes, ["serve --bg --https=443 http://127.0.0.1:3773"]),
        ),
      ),
      Effect.provide(layer),
    );
  });

  it.effect("removes a route set by a Serve call that shutdown interrupted", () => {
    let serveStatus = "{}";
    const changes: Array<string> = [];
    const setting = Deferred.makeUnsafe<void>();
    const layer = layerWindowsTailscale((args) => {
      if (args[0] === "status") return Effect.succeed(mockHandle({ stdout: tailscaleStatusJson }));
      if (isServeStatus(args)) return Effect.succeed(mockHandle({ stdout: serveStatus }));
      changes.push(args.join(" "));
      if (args[1] !== "--bg") return Effect.succeed(mockHandle({}));
      // tailscaled has applied the route, but the CLI has not exited yet.
      serveStatus = serveStatusProxyingTo(3773);
      return Deferred.succeed(setting, undefined).pipe(
        Effect.as(
          ChildProcessSpawner.makeHandle({
            ...mockHandle({}),
            exitCode: Effect.never,
          }),
        ),
      );
    });

    return Effect.gen(function* () {
      const server = yield* keepTailscaleServe({
        localHost: "127.0.0.1",
        localPort: 3773,
        servePort: 443,
      }).pipe(Effect.andThen(Effect.never), Effect.scoped, Effect.forkChild);
      yield* Deferred.await(setting);
      yield* Fiber.interrupt(server);
      assert.deepEqual(changes, [
        "serve --bg --https=443 http://127.0.0.1:3773",
        "serve --https=443 --set-path=/ off",
      ]);
    }).pipe(Effect.provide(layer));
  });
});
