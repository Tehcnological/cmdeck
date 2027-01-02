import * as Context from "effect/Context";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Jwks from "effect/jose/Jwks";
import * as Jwt from "effect/jose/Jwt";

import { WEBHOOK_ROUTE_PREFIX } from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../serverSettings.ts";

export interface AccessRequest {
  /** The `Host` header; `cloudflared` keeps the tunnel hostname there. */
  readonly host: string | undefined;
  readonly path: string;
  readonly assertion: string | undefined;
  /** True when Cloudflare tunnel proxy headers (`cf-ray`, `cf-connecting-ip`, `cf-visitor`) are present. */
  readonly hasCloudflareHeaders?: boolean | undefined;
}

const CLOUDFLARE_TUNNEL_HEADERS = ["cf-ray", "cf-connecting-ip", "cf-visitor"] as const;

const hasCloudflareTunnelHeaders = (
  headers: HttpServerRequest.HttpServerRequest["headers"],
): boolean => CLOUDFLARE_TUNNEL_HEADERS.some((name) => headers[name] !== undefined);

const normalizedRequestPath = (url: string): string => {
  const raw = url.split("?", 1)[0] ?? "";
  try {
    return new URL(raw, "http://localhost").pathname;
  } catch {
    return raw;
  }
};

export class CloudflareAccess extends Context.Service<
  CloudflareAccess,
  {
    /**
     * False only for a request on the tunnel hostname, while checking is on, without an assertion
     * this Access application signed. Every other request passes untouched and costs no I/O.
     */
    readonly admits: (request: AccessRequest) => Effect.Effect<boolean>;
  }
>()("t3/fork/cloudflareAccess/CloudflareAccess") {}

const hostnameOf = (value: string): string | null => {
  try {
    return new URL(value.includes("://") ? value : `http://${value}`).hostname.toLowerCase();
  } catch {
    return null;
  }
};

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const signature = yield* Signature.Signature;
  // A redirected key set is refused rather than followed (see Jwks.makeRemote).
  const http = (yield* HttpClient.HttpClient).pipe(
    HttpClient.transformResponse(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    ),
  );
  const lock = yield* Semaphore.make(1);
  const layerScope = yield* Scope.Scope;
  let keys:
    | {
        readonly teamDomain: string;
        readonly jwks: Jwks.Jwks["Service"];
        readonly scope: Scope.Closeable;
      }
    | undefined;

  // Built on first use for a team, so nothing is fetched until a tunnel request needs it.
  const keysFor = (teamDomain: string) =>
    lock.withPermit(
      Effect.gen(function* () {
        if (keys?.teamDomain === teamDomain) return keys.jwks;
        if (keys) yield* Scope.close(keys.scope, Exit.void);
        const scope = yield* Scope.fork(layerScope);
        const jwks = yield* Jwks.makeRemote({
          url: `https://${teamDomain}/cdn-cgi/access/certs`,
        }).pipe(Scope.provide(scope), Effect.provideService(HttpClient.HttpClient, http));
        keys = { teamDomain, jwks, scope };
        return jwks;
      }),
    );

  const admits = Effect.fn("CloudflareAccess.admits")(
    function* (request: AccessRequest) {
      const current = yield* settings.getSettings;
      const access = current.cmdeck.cloudflareAccess;
      if (!access.enabled) return true;
      const tunnelHost = current.publicBaseUrl === "" ? null : hostnameOf(current.publicBaseUrl);
      const matchesTunnelHost =
        tunnelHost !== null &&
        request.host !== undefined &&
        hostnameOf(request.host) === tunnelHost;
      if (!matchesTunnelHost && request.hasCloudflareHeaders !== true) return true;
      // Webhook senders cannot sign in to Access; the route checks its own secret token.
      if (request.path.startsWith(`${WEBHOOK_ROUTE_PREFIX}/`)) return true;
      // Turned on without a team or audience: refuse rather than wave the tunnel through.
      if (!request.assertion || access.teamDomain === "" || access.audience === "") return false;
      const jwks = yield* keysFor(access.teamDomain);
      return yield* Jwt.verifyWithKeySet(Schema.Struct({}), request.assertion, {
        issuer: `https://${access.teamDomain}`,
        audience: access.audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp"],
      }).pipe(
        Effect.provideService(Jwks.Jwks, jwks),
        Effect.provideService(Signature.Signature, signature),
        Effect.as(true),
      );
    },
    // A bad token, an unreachable key set or unreadable settings all refuse: this check fails closed.
    Effect.orElseSucceed(() => false),
  );

  return CloudflareAccess.of({ admits });
});

export const layer = Layer.effect(CloudflareAccess, make);

/** Refuses tunnel requests `CloudflareAccess` does not admit, before any route or upgrade runs. */
export const layerHttpMiddleware = HttpRouter.middleware(
  (httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const access = yield* CloudflareAccess;
      const admitted = yield* access.admits({
        host: request.headers.host,
        path: normalizedRequestPath(request.url),
        assertion: request.headers["cf-access-jwt-assertion"],
        hasCloudflareHeaders: hasCloudflareTunnelHeaders(request.headers),
      });
      if (admitted) return yield* httpEffect;
      return HttpServerResponse.text("Cloudflare Access sign-in required.", { status: 403 });
    }),
  { global: true },
);
