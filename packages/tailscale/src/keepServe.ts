import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  disableTailscaleServe,
  ensureTailscaleServe,
  readTailscaleServeRootHolder,
  readTailscaleServeRoutesTo,
  readTailscaleStatus,
  TAILSCALE_SERVE_RETRY,
  TailscaleCommandExitError,
} from "./tailscale.ts";

const isTailscaleCommandExitError = Schema.is(TailscaleCommandExitError);

const releaseTailscaleServe = (configured: {
  readonly localHost: string;
  readonly localPort: number;
  readonly servePort: number;
}) =>
  Effect.all(
    [
      readTailscaleServeRoutesTo({
        host: configured.localHost,
        port: configured.localPort,
      }),
      readTailscaleStatus,
    ],
    { concurrency: 2 },
  ).pipe(
    // Another service may hold the root route by now, or it may sit under a
    // former name, where `off` would act on the current one; only ours goes.
    Effect.map(([routes, status]) =>
      routes.some(
        (route) =>
          route.servePort === configured.servePort &&
          route.mount === "/" &&
          route.owner === undefined &&
          route.ambiguous === undefined &&
          route.host?.toLowerCase() === status.magicDnsName?.toLowerCase(),
      ),
    ),
    Effect.option,
    Effect.flatMap((ours) =>
      // Tailscale is stopped or not installed, so there is no route to remove or report.
      Option.isNone(ours)
        ? Effect.logDebug("Tailscale Serve routes could not be read at shutdown", {
            servePort: configured.servePort,
          })
        : ours.value
          ? disableTailscaleServe({ servePort: configured.servePort }).pipe(
              Effect.tap(() =>
                Effect.logInfo("Tailscale Serve disabled", {
                  servePort: configured.servePort,
                }),
              ),
            )
          : Effect.logInfo("Tailscale Serve left on; its root route is not known to be ours", {
              servePort: configured.servePort,
            }),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("Failed to disable Tailscale Serve", {
        cause,
        servePort: configured.servePort,
      }),
    ),
  );

/**
 * Publishes the server at `localHost:localPort` on the root of `servePort` for as long as the scope
 * is open, and removes the route when the scope closes if it is still this server's.
 */
export const keepTailscaleServe = Effect.fn("tailscale.keepTailscaleServe")(function* (input: {
  /** As it appears in a URL, so an IPv6 address is bracketed. */
  readonly localHost: string;
  readonly localPort: number;
  readonly servePort: number;
}) {
  const localHost = input.localHost;
  const configured = {
    localPort: input.localPort,
    localHost: localHost.replace(/^\[|\]$/gu, ""),
    servePort: input.servePort,
  };
  const target = { host: configured.localHost, port: configured.localPort };
  const tailscaleServeRootHolder = readTailscaleServeRootHolder(configured.servePort, target);
  // Shutdown must not kill the CLI after tailscaled has the route but before it applies it, or
  // the removal finds nothing and the route lands just after. The command times out on its own.
  const ensure = Effect.uninterruptible(
    ensureTailscaleServe({
      localPort: configured.localPort,
      servePort: configured.servePort,
      localHost,
    }),
  );
  const unsupportedTarget = (cause: unknown) =>
    isTailscaleCommandExitError(cause) && cause.stderrDiagnostic === "unsupported-target";
  // Tailscale can come up after the server, so reading its routes and setting ours retry
  // until it answers. A port another server or app holds is left alone, and a Tailscale
  // that can only proxy to localhost will not change by retrying. Each retry reads the
  // routes again, since another server may take the port during the wait.
  const claim = tailscaleServeRootHolder.pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Tailscale Serve routes could not be read; retrying", {
        cause,
        servePort: configured.servePort,
      }),
    ),
    Effect.flatMap((holder) =>
      holder === "other"
        ? Effect.logWarning(
            "Tailscale Serve left off; its port already serves another server or app",
            { localPort: configured.localPort, servePort: configured.servePort },
          ).pipe(Effect.as("held" as const))
        : ensure.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning(
                unsupportedTarget(cause)
                  ? `Tailscale Serve left off; this Tailscale install can only proxy to localhost, not ${localHost}. Bind --host 127.0.0.1 or 0.0.0.0 to use Tailscale HTTPS.`
                  : "Failed to configure Tailscale Serve; retrying",
                {
                  cause,
                  localPort: configured.localPort,
                  servePort: configured.servePort,
                },
              ),
            ),
            Effect.as("set" as const),
          ),
    ),
    Effect.retry({
      schedule: TAILSCALE_SERVE_RETRY,
      while: (cause) => !unsupportedTarget(cause),
    }),
    Effect.orElseSucceed(() => "off" as const),
  );
  // Startup is not the only time the route can go stale, so whoever finds it on a dead
  // port takes it back.
  const repair = Effect.sleep("30 seconds").pipe(
    Effect.andThen(tailscaleServeRootHolder),
    Effect.flatMap((holder) =>
      holder === "dead"
        ? ensure.pipe(
            Effect.andThen(
              Effect.logInfo("Tailscale Serve repaired", {
                localPort: configured.localPort,
                servePort: configured.servePort,
              }),
            ),
          )
        : Effect.void,
    ),
    Effect.ignore,
    Effect.forever,
  );
  // Registered before the claim starts: shutdown can interrupt a Serve command after tailscaled
  // has applied the route, and `--bg` keeps it after the command dies. Removal only touches a
  // route that is verifiably ours, so a port another server holds is left alone.
  yield* Effect.addFinalizer(() => releaseTailscaleServe(configured));
  // Forked after the finalizer, so shutdown stops the claim before the removal reads the routes.
  yield* Effect.forkScoped(
    claim.pipe(
      Effect.flatMap((claimed) =>
        claimed === "off"
          ? Effect.void
          : (claimed === "set"
              ? Effect.logInfo("Tailscale Serve configured", {
                  localPort: configured.localPort,
                  servePort: configured.servePort,
                })
              : Effect.void
            ).pipe(Effect.andThen(repair)),
      ),
    ),
  );
});
