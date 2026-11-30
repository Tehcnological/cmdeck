import {
  AuthAccessReadScope,
  CMDECK_WS_METHODS,
  TailscaleServeCheckError,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as ServerConfig from "../../config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { handlers } from "./rpc.ts";
import { make, TailscaleServeCheck } from "./TailscaleServeCheck.ts";

const encoder = new TextEncoder();
const RUNNING = `{"BackendState":"Running","Self":{"DNSName":"desktop.tail.ts.net.","TailscaleIPs":["100.100.100.100"]}}`;
const serveTo = (port: number) =>
  JSON.stringify({
    TCP: { "443": { HTTPS: true } },
    Web: {
      "desktop.tail.ts.net:443": { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } },
    },
  });

const handle = (result: {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly code?: number;
}) =>
  ChildProcessSpawner.makeHandle({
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

/** A fake `tailscale.exe`: reads answer from `state`, every other call is recorded as a change. */
function fakeTailscale(
  state: { serve: string; installed?: boolean },
  listening = new Set<number>(),
) {
  const changes: Array<string> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    const { command: executable, args } = command as unknown as {
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    };
    if (state.installed === false) return Effect.die(new Error(`spawn ${executable} ENOENT`));
    const line = args.join(" ");
    if (line === "status --json") return Effect.succeed(handle({ stdout: RUNNING }));
    if (line === "serve status --json") return Effect.succeed(handle({ stdout: state.serve }));
    changes.push(`${executable} ${line}`);
    state.serve = serveTo(3773);
    return Effect.succeed(handle({}));
  });
  return { changes, spawner, listening };
}

function layerCheck(
  fake: ReturnType<typeof fakeTailscale>,
  options: { readonly host?: string; readonly linked?: boolean } = {},
) {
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
        ServerSettings.layerTest({ linkedEnvironmentsEnabled: options.linked ?? true }),
        ManagedPolicy.layerTest(),
      ),
    ),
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

  it.effect("adds the persistent route only when asked, with exactly the serve command", () => {
    const fake = fakeTailscale({ serve: "{}" });
    return Effect.gen(function* () {
      const check = yield* TailscaleServeCheck;
      yield* check.status();
      expect(fake.changes).toEqual([]);
      expect(yield* check.fix()).toEqual({ missing: false, port: 3773 });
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
