// Fork-only (#91). A server that listens only on loopback is reachable from other tailnet machines
// only through a Tailscale Serve route. This notices when that route is gone and, only when a
// person asks, adds a persistent one. CMDeck records each route it adds, so Settings can show and
// remove it, and takes it back when Linked environments is turned off.
import { TailscaleServeCheckError, type TailscaleServeCheckStatus } from "@t3tools/contracts/fork";
import { errorTag } from "@t3tools/shared/errorTag";
import { formatHostForUrl } from "@t3tools/shared/hostClassification";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import {
  disableTailscaleServe,
  ensureTailscaleServe,
  readTailscaleServeRootHolder,
  readTailscaleServeRoutesTo,
  readTailscaleStatus,
  type TailscaleCommandError,
  type TailscaleServeHttpsDisabledError,
  type TailscaleServeRoute,
  type TailscaleStatusParseError,
} from "@t3tools/tailscale";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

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
    /** Turns off the routes `fix` added, where they still forward to the server they were added for. */
    readonly remove: () => Effect.Effect<TailscaleServeCheckStatus, TailscaleServeCheckError>;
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

/**
 * A root or TCP route reaches this server only through a loopback target; a name such as
 * `another-machine` may resolve anywhere, so it does not count.
 */
const reachesHere = (route: TailscaleServeRoute) =>
  (route.mount === undefined || route.mount === "/") &&
  (route.ambiguous === undefined || route.ambiguous.toLowerCase() === "localhost");

interface AddedRoute {
  readonly servePort: number;
  readonly localHost: string;
  readonly localPort: number;
}

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettingsService;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const net = yield* NetService.NetService;
  const platform = yield* HostProcess.Platform;
  const sql = yield* SqlClient.SqlClient;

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
      Effect.provideService(HostProcess.Platform, platform),
    );
  // Links need the user's opt-in, and a managed policy that switches them off vetoes it.
  const linksVetoed = policy.document?.limits?.linkedEnvironments === false;
  const linkedNow = settings.getSettings.pipe(
    Effect.map((current) => current.linkedEnvironmentsEnabled && !linksVetoed),
    Effect.orElseSucceed(() => false),
  );
  const listAdded = sql<AddedRoute>`SELECT serve_port AS "servePort", local_host AS "localHost",
    local_port AS "localPort" FROM tailscale_serve_added_routes`;

  const status = Effect.fn("TailscaleServeCheck.status")(function* () {
    const ok = { missing: false, port };
    // A server bound beyond loopback answers on its tailnet address without Serve.
    if (!loopbackOnly) return ok;
    const watching =
      allowsRemoteClients(policy) && (config.tailscaleServeEnabled || (yield* linkedNow));
    // With Tailscale HTTPS on, its own route is the one that publishes this server.
    const added = config.tailscaleServeEnabled
      ? []
      : yield* listAdded.pipe(Effect.orElseSucceed((): ReadonlyArray<AddedRoute> => []));
    if (!watching && added.length === 0) return ok;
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
    const reaching = routes.value.filter(reachesHere);
    const addedServePort = added.find(
      (record) =>
        record.localPort === port &&
        reaching.some(
          (route) =>
            route.servePort === record.servePort &&
            route.mount === "/" &&
            route.owner === undefined,
        ),
    )?.servePort;
    return {
      missing: watching && reaching.length === 0,
      port,
      ...(addedServePort === undefined ? {} : { addedServePort }),
    };
  });

  const fail = (detail: string) => Effect.fail(new TailscaleServeCheckError({ detail }));
  const explain = Effect.mapError(
    (cause: Parameters<typeof describeTailscaleFailure>[0]) =>
      new TailscaleServeCheckError({ detail: describeTailscaleFailure(cause) }),
  );
  const recordFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("tailscale-serve-check.record-failed", { errorTag: errorTag(cause) }),
      ),
      Effect.mapError(
        () =>
          new TailscaleServeCheckError({
            detail:
              "CMDeck could not read or save its record of the Tailscale Serve routes it added.",
          }),
      ),
    );
  const forget = (servePort: number) =>
    sql`DELETE FROM tailscale_serve_added_routes WHERE serve_port = ${servePort}`.pipe(
      recordFailure,
    );

  // Only a route that still forwards to the server it was added for goes; another app may hold
  // the port by now. One under a former machine name stays too, since `off` acts on the current one.
  const takeBack = Effect.fn("TailscaleServeCheck.takeBack")(function* (route: AddedRoute) {
    const [routes, tailscale] = yield* provide(
      Effect.all(
        [
          readTailscaleServeRoutesTo({ host: route.localHost, port: route.localPort }),
          readTailscaleStatus,
        ],
        { concurrency: 2 },
      ),
    ).pipe(explain);
    const ours = routes.some(
      (found) =>
        found.servePort === route.servePort &&
        found.mount === "/" &&
        found.owner === undefined &&
        found.ambiguous === undefined &&
        tailscale.magicDnsName !== null &&
        found.host?.toLowerCase() === tailscale.magicDnsName.toLowerCase(),
    );
    if (ours) {
      yield* provide(disableTailscaleServe({ servePort: route.servePort })).pipe(explain);
      yield* Effect.logInfo("Tailscale Serve route CMDeck added is removed", {
        servePort: route.servePort,
      });
    }
    yield* forget(route.servePort);
  });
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
      const servePort = config.tailscaleServePort;
      // Recorded first, so a route that lands is never one CMDeck cannot find to remove.
      if (!config.tailscaleServeEnabled) {
        yield* sql`INSERT INTO tailscale_serve_added_routes (serve_port, local_host, local_port)
          VALUES (${servePort}, ${target.host}, ${port})
          ON CONFLICT (serve_port) DO UPDATE SET local_host = excluded.local_host,
            local_port = excluded.local_port`.pipe(recordFailure);
      }
      yield* provide(
        ensureTailscaleServe({
          localPort: port,
          servePort,
          localHost: formatHostForUrl(target.host),
        }),
      ).pipe(
        // A timed-out CLI may still have applied the route, so its record stays for Remove.
        Effect.tapError((cause) =>
          config.tailscaleServeEnabled || cause._tag === "TailscaleCommandTimeoutError"
            ? Effect.void
            : Effect.ignore(forget(servePort)),
        ),
        explain,
      );
      yield* Effect.logInfo("Tailscale Serve route added on request", {
        localPort: port,
        servePort: config.tailscaleServePort,
      });
    }
    const after = yield* status();
    // The holder check counts a proxy to an unresolved hostname as ours; the warning does not.
    if (holder === "ours" && after.missing) {
      return yield* fail(
        `Tailscale Serve port ${String(config.tailscaleServePort)} forwards to a hostname CMDeck can't confirm is this server, so it left it alone. Point that route at 127.0.0.1 or free the port in Tailscale Serve, then try again.`,
      );
    }
    return after;
  });

  const remove = Effect.fn("TailscaleServeCheck.remove")(function* () {
    if (config.tailscaleServeEnabled) {
      return yield* fail(
        "Tailscale HTTPS publishes this server. Turn it off in Sharing & access to remove its route.",
      );
    }
    const added = yield* listAdded.pipe(recordFailure);
    yield* Effect.forEach(added, takeBack, { discard: true });
    return yield* status();
  });

  // Linked environments is what Fix it publishes for, so turning it off takes the routes back.
  if (!config.tailscaleServeEnabled) {
    const changes = yield* settings.subscribeChanges;
    yield* Stream.concat(
      Stream.fromEffect(linkedNow),
      changes.pipe(Stream.map((current) => current.linkedEnvironmentsEnabled && !linksVetoed)),
    ).pipe(
      Stream.changes,
      Stream.filter((linked) => !linked),
      Stream.runForEach(() =>
        listAdded.pipe(
          recordFailure,
          Effect.flatMap((added) => Effect.forEach(added, takeBack, { discard: true })),
          Effect.catch((cause) =>
            Effect.logWarning("Could not remove the Tailscale Serve route CMDeck added", {
              cause,
            }),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }

  return TailscaleServeCheck.of({ status, fix, remove });
});

export const layer = Layer.effect(TailscaleServeCheck, make).pipe(Layer.provide(NetService.layer));
