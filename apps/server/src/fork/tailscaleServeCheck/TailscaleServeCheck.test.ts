import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import { CMDECK_WS_METHODS, TailscaleServeCheckError } from "@t3tools/contracts/fork";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as ServerConfig from "../../config.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { handlers } from "./rpc.ts";
import { make, TailscaleServeCheck } from "./TailscaleServeCheck.ts";

const encoder = new TextEncoder();
const RUNNING = `{"BackendState":"Running","Self":{"DNSName":"desktop.tail.ts.net.","TailscaleIPs":["100.100.100.100"]}}`;
const serveTo = (port: number, host = "127.0.0.1") =>
  JSON.stringify({
    TCP: { "443": { HTTPS: true } },
    Web: {
      "desktop.tail.ts.net:443": { Handlers: { "/": { Proxy: `http://${host}:${port}` } } },
    },
  });
const OFF = "tailscale.exe serve --https=443 --set-path=/ off";

const handle = (result: {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly code?: number;
}) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0)),
    exitStatus: Effect.succeed({
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(result.code ?? 0),
    }),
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

/**
 * A fake `tailscale.exe`: reads answer from `state`, every other call is recorded as a change.
 * `serve --bg` publishes this server and `off` clears every route. With `serveHangs`, `serve --bg`
 * applies the route but never exits, as a CLI that times out after tailscaled took the change.
 */
function fakeTailscale(
  state: { serve: string; installed?: boolean; serveHangs?: boolean },
  listening = new Set<number>(),
) {
  const changes: Array<string> = [];
  const turnedOff = Deferred.makeUnsafe<void>();
  const serving = Deferred.makeUnsafe<void>();
  const spawner = ChildProcessSpawner.make((command) => {
    const { command: executable, args } = command as unknown as {
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    };
    if (state.installed === false) return Effect.die(new Error(`spawn ${executable} ENOENT`));
    const line = args.join(" ");
    if (line === "status --json" || line === "status --json --peers=false")
      return Effect.succeed(handle({ stdout: RUNNING }));
    if (line === "serve status --json") return Effect.succeed(handle({ stdout: state.serve }));
    changes.push(`${executable} ${line}`);
    const off = args.at(-1) === "off";
    state.serve = off ? "{}" : serveTo(3773);
    if (off) Deferred.doneUnsafe(turnedOff, Effect.void);
    if (!off && state.serveHangs) {
      Deferred.doneUnsafe(serving, Effect.void);
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          ...handle({}),
          exitCode: Effect.never,
          exitStatus: Effect.never,
        }),
      );
    }
    return Effect.succeed(handle({}));
  });
  return { changes, spawner, listening, turnedOff, serving };
}

function layerCheck(
  fake: ReturnType<typeof fakeTailscale>,
  options: {
    readonly host?: string;
    readonly linked?: boolean | SubscriptionRef.SubscriptionRef<boolean>;
    readonly policy?: Parameters<typeof ManagedPolicy.layerTest>[0];
  } = {},
) {
  const settingsWith = (linkedEnvironmentsEnabled: boolean) =>
    ({ linkedEnvironmentsEnabled }) as ServerSettings;
  const layerSettings = Layer.unwrap(
    Effect.gen(function* () {
      const linked =
        typeof options.linked === "object"
          ? options.linked
          : yield* SubscriptionRef.make(options.linked ?? true);
      return Layer.mock(ServerSettingsService)({
        getSettings: SubscriptionRef.get(linked).pipe(Effect.map(settingsWith)),
        subscribeChanges: Effect.succeed(
          SubscriptionRef.changes(linked).pipe(Stream.map(settingsWith)),
        ),
      });
    }),
  );
  return Layer.effect(TailscaleServeCheck, make).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fake.spawner),
        Layer.succeed(HostProcess.Platform, "win32"),
        Layer.mock(NetService.NetService, {
          hasListenerOnHost: (port) => Effect.succeed(fake.listening.has(port)),
        }),
        Layer.mock(ServerConfig.ServerConfig)({
          host: options.host ?? "127.0.0.1",
          port: 3773,
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
        } as never),
        layerSettings,
        ManagedPolicy.layerTest(options.policy),
      ),
    ),
    Layer.provideMerge(Sqlite.layerMemory),
  );
}

describe("TailscaleServeCheck", () => {
  it.effect("reports a missing route until one forwards to the server's port", () => {
    const state = { serve: "{}" };
    const fake = fakeTailscale(state);
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      expect(yield* check.status()).toEqual({ missing: true, port: 3773 });
      // A route to another server's port does not reach this one.
      state.serve = serveTo(3783);
      expect(yield* check.status()).toEqual({ missing: true, port: 3773 });
      state.serve = serveTo(3773);
      expect(yield* check.status()).toEqual({ missing: false, port: 3773 });
      expect(fake.changes).toEqual([]);
    }).pipe(Effect.provide(layerCheck(fake)));
  });

  it.effect("stays quiet when nothing needs the tailnet route", () => {
    const fake = fakeTailscale({ serve: "{}" });
    return Effect.gen(function* () {
      expect(yield* (yield* TailscaleServeCheck).status()).toEqual({ missing: false, port: 3773 });
    }).pipe(
      Effect.provide(layerCheck(fake, { linked: false })),
      Effect.andThen(
        Effect.gen(function* () {
          // Bound to every interface, peers reach it on its tailnet address directly.
          expect(yield* (yield* TailscaleServeCheck).status()).toEqual({
            missing: false,
            port: 3773,
          });
        }).pipe(Effect.provide(layerCheck(fake, { host: "0.0.0.0" }))),
      ),
    );
  });

  it.effect(
    "stays quiet when a policy switches links off, even with Linked environments on",
    () => {
      const fake = fakeTailscale({ serve: "{}" });
      return Effect.gen(function* () {
        expect(yield* (yield* TailscaleServeCheck).status()).toEqual({
          missing: false,
          port: 3773,
        });
        expect(fake.changes).toEqual([]);
      }).pipe(
        Effect.provide(
          layerCheck(fake, {
            linked: true,
            policy: {
              schemaVersion: 1,
              organization: "Example Corp",
              limits: { linkedEnvironments: false },
            },
          }),
        ),
      );
    },
  );

  it.effect("adds the persistent route only when asked, with exactly the serve command", () => {
    const fake = fakeTailscale({ serve: "{}" });
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      yield* check.status();
      expect(fake.changes).toEqual([]);
      expect(yield* check.fix()).toEqual({ missing: false, port: 3773, addedServePort: 443 });
      expect(fake.changes).toEqual(["tailscale.exe serve --bg --https=443 http://127.0.0.1:3773"]);
    }).pipe(Effect.provide(layerCheck(fake)));
  });

  it.effect("leaves another app's Serve port alone", () => {
    const fake = fakeTailscale({ serve: serveTo(8080) }, new Set([8080]));
    return Effect.gen(function* () {
      const error = yield* (yield* TailscaleServeCheck).fix().pipe(Effect.flip);
      expect(error.message).toContain("already serves another app");
      expect(fake.changes).toEqual([]);
    }).pipe(Effect.provide(layerCheck(fake)));
  });

  it.effect("says Tailscale is missing when the CLI cannot start", () => {
    const fake = fakeTailscale({ serve: "{}", installed: false });
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      expect(yield* check.status()).toEqual({ missing: false, port: 3773 });
      const error = yield* check.fix().pipe(Effect.flip);
      expect(error).toBeInstanceOf(TailscaleServeCheckError);
      expect(error.message).toContain("tailscale.exe was not found");
    }).pipe(Effect.provide(layerCheck(fake)));
  });

  it.effect("does not count a proxy to a hostname that may be another machine", () => {
    const state = { serve: serveTo(3773, "another-machine") };
    const fake = fakeTailscale(state);
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      expect(yield* check.status()).toEqual({ missing: true, port: 3773 });
      const error = yield* check.fix().pipe(Effect.flip);
      expect(error.message).toContain("can't confirm is this server");
      expect(fake.changes).toEqual([]);
      state.serve = serveTo(3773, "localhost");
      expect(yield* check.status()).toEqual({ missing: false, port: 3773 });
    }).pipe(Effect.provide(layerCheck(fake)));
  });

  it.effect("shows the route it added and removes it on request", () => {
    const fake = fakeTailscale({ serve: "{}" });
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      yield* check.fix();
      expect(yield* check.status()).toEqual({ missing: false, port: 3773, addedServePort: 443 });
      expect(yield* check.remove()).toEqual({ missing: true, port: 3773 });
      expect(fake.changes).toEqual([
        "tailscale.exe serve --bg --https=443 http://127.0.0.1:3773",
        OFF,
      ]);
    }).pipe(Effect.provide(layerCheck(fake)));
  });

  it.effect("keeps the record of a route whose serve command timed out", () => {
    const state = { serve: "{}", serveHangs: true };
    const fake = fakeTailscale(state);
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      const fixing = yield* check.fix().pipe(Effect.flip, Effect.forkChild);
      yield* Deferred.await(fake.serving);
      yield* TestClock.adjust("11 seconds");
      expect((yield* Fiber.join(fixing)).message).toContain("did not answer in time");
      // tailscaled applied the route before the CLI timed out, so Remove still finds it.
      expect(yield* check.status()).toEqual({ missing: false, port: 3773, addedServePort: 443 });
      expect(yield* check.remove()).toEqual({ missing: true, port: 3773 });
      expect(fake.changes.at(-1)).toBe(OFF);
    }).pipe(Effect.provide(layerCheck(fake)));
  });

  it.effect("leaves the current name's route alone after a rename", () => {
    const state = { serve: "{}" };
    const fake = fakeTailscale(state);
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      yield* check.fix();
      // The route CMDeck added sits under the old name; another app holds the current one.
      state.serve = JSON.stringify({
        TCP: { "443": { HTTPS: true } },
        Web: {
          "old-name.tail.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3773" } } },
          "desktop.tail.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:8080" } } },
        },
      });
      yield* check.remove();
      expect(fake.changes).toEqual(["tailscale.exe serve --bg --https=443 http://127.0.0.1:3773"]);
    }).pipe(Effect.provide(layerCheck(fake)));
  });

  it.effect("takes back only the route it added when Linked environments is turned off", () => {
    const fake = fakeTailscale({ serve: "{}" });
    return Effect.gen(function* () {
      const linked = yield* SubscriptionRef.make(true);
      yield* Effect.gen(function* () {
        const check = yield* TailscaleServeCheck;
        yield* check.fix();
        yield* SubscriptionRef.set(linked, false);
        yield* Deferred.await(fake.turnedOff);
        expect(fake.changes.at(-1)).toBe(OFF);
        expect(yield* check.status()).toEqual({ missing: false, port: 3773 });
      }).pipe(Effect.provide(layerCheck(fake, { linked })));
    });
  });

  it.effect("leaves a hand-made route alone when Linked environments is off", () => {
    const fake = fakeTailscale({ serve: serveTo(3773) });
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      expect(yield* check.status()).toEqual({ missing: false, port: 3773 });
      expect(yield* check.remove()).toEqual({ missing: false, port: 3773 });
      expect(fake.changes).toEqual([]);
    }).pipe(Effect.provide(layerCheck(fake, { linked: false })));
  });

  it.effect("refuses the fix without access:write before it runs", () => {
    const fake = fakeTailscale({ serve: "{}" });
    const tested = [
      CMDECK_WS_METHODS.tailscaleServeCheckStatus,
      CMDECK_WS_METHODS.tailscaleServeCheckFix,
    ] as const;
    // The scope middleware sits on the merged group, as the server serves it.
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
          (typeof tested)[number]
        > => !(tested as ReadonlyArray<string>).includes(tag),
      ),
    );
    return Effect.gen(function* () {
      const handled = yield* handlers;
      const reader = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(group.toLayer(handled), RpcAuthorization.layer([AuthAccessReadScope])),
        ),
      );
      expect(yield* reader[CMDECK_WS_METHODS.tailscaleServeCheckStatus]({})).toEqual({
        missing: true,
        port: 3773,
      });
      expect(
        yield* reader[CMDECK_WS_METHODS.tailscaleServeCheckFix]({}).pipe(Effect.flip),
      ).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: "access:write",
      });
      expect(fake.changes).toEqual([]);
    }).pipe(Effect.provide(layerCheck(fake)));
  });
});
