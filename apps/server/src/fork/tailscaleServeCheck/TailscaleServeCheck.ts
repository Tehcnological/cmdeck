// Fork-only (#91). A server that listens only on loopback is reachable from other tailnet machines
// only through a Tailscale Serve route. This notices when that route is gone and, only when a
// person asks, adds a persistent one. It never changes Tailscale on its own.
import { TailscaleServeCheckError, type TailscaleServeCheckStatus } from "@t3tools/contracts";
import { formatHostForUrl } from "@t3tools/shared/hostClassification";
import * as NetService from "@t3tools/shared/Net";
import {
  ensureTailscaleServe,
  readTailscaleServeRootHolder,
  readTailscaleServeRoutesTo,
  readTailscaleStatus,
  type TailscaleCommandError,
  type TailscaleServeHttpsDisabledError,
  type TailscaleStatusParseError,
} from "@t3tools/tailscale";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { allowsRemoteClients } from "../../policy/managedLimits.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { isLoopbackHost } from "../../startupAccess.ts";

export class TailscaleServeCheck extends Context.Service<
  TailscaleServeCheck,
  {
    readonly status: () => Effect.Effect<TailscaleServeCheckStatus>;
    /** Adds `tailscale serve --bg` for this server's port, unless another app holds the root. */
    readonly fix: () => Effect.Effect<TailscaleServeCheckStatus, TailscaleServeCheckError>;
  }
>()("t3/fork/tailscaleServeCheck/TailscaleServeCheck") {}

/** Why a Tailscale call failed, in words the person can act on; stderr is never quoted. */
export const describeTailscaleFailure = (
  cause: TailscaleCommandError | TailscaleServeHttpsDisabledError | TailscaleStatusParseError,
): string => {
  switch (cause._tag) {
    case "TailscaleCommandSpawnError":
      return `${cause.executable} was not found. Install Tailscale on this machine and make sure it is on the PATH, then try again.`;
    case "TailscaleCommandTimeoutError":
      return "Tailscale did not answer in time. Check that Tailscale is running, then try again.";
    case "TailscaleServeHttpsDisabledError":
      return cause.message;
    case "TailscaleCommandExitError":
      switch (cause.stderrDiagnostic) {
        case "not-logged-in":
          return "Tailscale is not signed in on this machine. Sign in, then try again.";
        case "not-running":
          return "Tailscale is not running on this machine. Start it, then try again.";
        case "permission-denied":
          return "Tailscale refused the change: this user may not change Serve. On Linux, run `sudo tailscale set --operator=$USER` once, then try again.";
        default:
          return `tailscale serve failed with exit code ${String(cause.exitCode)}.`;
      }
    default:
      return "Tailscale Serve's configuration could not be read.";
  }
};

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettingsService;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const net = yield* NetService.NetService;

  // `undefined` binds 127.0.0.1 and `""` binds every interface (managedLimits.checkServerReachability).
  const bound = config.host ?? "127.0.0.1";
  const loopbackOnly = bound !== "" && isLoopbackHost(bound);
  const port = config.port;
  const target = {
    host: bound === "localhost" ? "127.0.0.1" : bound.replace(/^\[|\]$/gu, ""),
    port,
  };
  const provide = <A, E>(
    effect: Effect.Effect<A, E, ChildProcessSpawner.ChildProcessSpawner | NetService.NetService>,
  ) =>
    effect.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(NetService.NetService, net),
    );

  const status = Effect.fn("TailscaleServeCheck.status")(function* () {
    const ok = { missing: false, port };
    // A server bound beyond loopback answers on its tailnet address without Serve.
    if (!loopbackOnly || !allowsRemoteClients(policy)) return ok;
    const linked = yield* settings.getSettings.pipe(
      Effect.map((current) => current.linkedEnvironmentsEnabled),
      Effect.orElseSucceed(() => false),
    );
    if (!linked && !config.tailscaleServeEnabled) return ok;
    // Not installed, stopped or signed out: this machine is not on a tailnet to be reached over.
    const tailscale = yield* Effect.option(provide(readTailscaleStatus));
    if (
      Option.isNone(tailscale) ||
      tailscale.value.running !== true ||
      tailscale.value.magicDnsName === null
    ) {
      return ok;
    }
    const routes = yield* Effect.option(provide(readTailscaleServeRoutesTo(target)));
    if (Option.isNone(routes)) return ok;
    return {
      missing: !routes.value.some((route) => route.mount === undefined || route.mount === "/"),
      port,
    };
  });

  const fail = (detail: string) => Effect.fail(new TailscaleServeCheckError({ detail }));
  const explain = Effect.mapError(
    (cause: Parameters<typeof describeTailscaleFailure>[0]) =>
      new TailscaleServeCheckError({ detail: describeTailscaleFailure(cause) }),
  );
  const fix = Effect.fn("TailscaleServeCheck.fix")(function* () {
    if (!loopbackOnly) {
      return yield* fail(
        "This server listens beyond loopback, so other tailnet machines reach it without Tailscale Serve.",
      );
    }
    if (!allowsRemoteClients(policy)) {
      return yield* fail("Your organization's policy does not allow remote access to this server.");
    }
    const holder = yield* provide(
      readTailscaleServeRootHolder(config.tailscaleServePort, target),
    ).pipe(explain);
    if (holder === "other") {
      return yield* fail(
        `Tailscale Serve port ${String(config.tailscaleServePort)} already serves another app, so CMDeck left it alone. Free that port in Tailscale Serve, then try again.`,
      );
    }
    if (holder !== "ours") {
      yield* provide(
        ensureTailscaleServe({
          localPort: port,
          servePort: config.tailscaleServePort,
          localHost: formatHostForUrl(target.host),
        }),
      ).pipe(explain);
      yield* Effect.logInfo("Tailscale Serve route added on request", {
        localPort: port,
        servePort: config.tailscaleServePort,
      });
    }
    return yield* status();
  });

  return TailscaleServeCheck.of({ status, fix });
});

export const layer = Layer.effect(TailscaleServeCheck, make).pipe(Layer.provide(NetService.layer));
