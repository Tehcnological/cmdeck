// oxlint-disable effecttsgo/node-builtin-import -- Signs test tokens with real RSA keys.
import * as NodeCrypto from "node:crypto";

import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ServerSettings from "../../serverSettings.ts";
import * as CloudflareAccess from "./CloudflareAccess.ts";

const TEAM = "myteam.cloudflareaccess.com";
const AUD = "a".repeat(64);
const TUNNEL = "t3.example.com";
const NOW = 1_800_000_000;

const makeKey = (kid: string) => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256" } };
};
const KEY_A = makeKey("key-a");
const KEY_B = makeKey("key-b");

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const sign = (
  claims: Record<string, unknown>,
  options: { readonly key?: ReturnType<typeof makeKey>; readonly header?: object } = {},
) => {
  const key = options.key ?? KEY_A;
  const input = `${b64({ alg: "RS256", kid: key.kid, typ: "JWT", ...options.header })}.${b64(claims)}`;
  const signature = NodeCrypto.sign("sha256", Buffer.from(input), key.privateKey);
  return `${input}.${signature.toString("base64url")}`;
};
const claims = (overrides: Record<string, unknown> = {}) => ({
  aud: [AUD],
  iss: `https://${TEAM}`,
  email: "me@example.com",
  iat: NOW - 60,
  nbf: NOW - 60,
  exp: NOW + 3600,
  ...overrides,
});

type Access = Partial<{ enabled: boolean; teamDomain: string; audience: string }>;
const run = <A>(
  input: {
    readonly access?: Access;
    readonly publicBaseUrl?: string;
    readonly keys?: () => ReadonlyArray<object>;
    readonly status?: number;
  },
  body: (
    access: CloudflareAccess.CloudflareAccess["Service"],
    fetches: Array<string>,
  ) => Effect.Effect<A>,
) => {
  const fetches: Array<string> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      fetches.push(request.url);
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ keys: input.keys?.() ?? [KEY_A.jwk] }, { status: input.status ?? 200 }),
      );
    }),
  );
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW * 1000);
    return yield* body(yield* CloudflareAccess.CloudflareAccess, fetches);
  }).pipe(
    Effect.provide(
      CloudflareAccess.layer.pipe(
        Layer.provide(
          ServerSettings.layerTest({
            publicBaseUrl: input.publicBaseUrl ?? `https://${TUNNEL}`,
            cmdeck: {
              cloudflareAccess: { enabled: true, teamDomain: TEAM, audience: AUD, ...input.access },
            },
          }),
        ),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
        Layer.provide(PlatformNodeCrypto.layerSignature),
      ),
    ),
  );
};

const onTunnel = (assertion: string | undefined, path = "/ws") => ({
  host: TUNNEL,
  path,
  assertion,
});

describe("Cloudflare Access assertion check", () => {
  const table: ReadonlyArray<readonly [string, string | undefined, boolean]> = [
    ["a valid assertion", sign(claims()), true],
    ["no assertion", undefined, false],
    ["garbage", "not-a-jwt", false],
    ["alg none", `${b64({ alg: "none", kid: "key-a" })}.${b64(claims())}.`, false],
    ["alg HS256", sign(claims(), { header: { alg: "HS256" } }), false],
    ["another application's audience", sign(claims({ aud: ["b".repeat(64)] })), false],
    ["another team's issuer", sign(claims({ iss: "https://other.cloudflareaccess.com" })), false],
    ["an expired assertion", sign(claims({ exp: NOW - 1 })), false],
    ["an assertion not valid yet", sign(claims({ nbf: NOW + 600 })), false],
    ["no exp", sign({ ...claims(), exp: undefined }), false],
    ["a key the team never published", sign(claims(), { key: KEY_B }), false],
    [
      "a tampered payload",
      `${sign(claims()).split(".")[0]}.${b64(claims({ email: "x" }))}.${sign(claims()).split(".")[2]}`,
      false,
    ],
  ];
  it.effect.each(table)("on the tunnel hostname, %s is admitted: %s", ([, assertion, expected]) =>
    run({}, (access) =>
      Effect.gen(function* () {
        expect(yield* access.admits(onTunnel(assertion))).toBe(expected);
      }),
    ),
  );

  it.effect("never checks LAN, Tailscale, loopback or other hostnames", () =>
    run({}, (access, fetches) =>
      Effect.gen(function* () {
        for (const host of [
          "127.0.0.1:3783",
          "localhost:3783",
          "192.168.1.20:3783",
          "desktop.tail1234.ts.net",
          "[::1]:3783",
          "other.example.com",
          undefined,
        ]) {
          expect(yield* access.admits({ host, path: "/ws", assertion: undefined })).toBe(true);
        }
        expect(fetches).toEqual([]);
      }),
    ),
  );

  it.effect("matches the tunnel hostname whatever its case or port", () =>
    run({}, (access) =>
      Effect.gen(function* () {
        expect(yield* access.admits({ ...onTunnel(undefined), host: "T3.Example.com:443" })).toBe(
          false,
        );
      }),
    ),
  );

  it.effect("lets webhooks through, since they carry their own secret", () =>
    run({}, (access) =>
      Effect.gen(function* () {
        expect(yield* access.admits(onTunnel(undefined, "/api/hooks/abc/token"))).toBe(true);
        expect(yield* access.admits(onTunnel(undefined, "/api/hooksx"))).toBe(false);
      }),
    ),
  );

  it.effect("picks up a rotated key, but does not refetch for every unknown kid", () => {
    let published: ReadonlyArray<object> = [KEY_A.jwk];
    return run({ keys: () => published }, (access, fetches) =>
      Effect.gen(function* () {
        expect(yield* access.admits(onTunnel(sign(claims())))).toBe(true);
        published = [KEY_A.jwk, KEY_B.jwk];
        // Inside the cooldown an unknown kid does not reach Cloudflare again.
        expect(yield* access.admits(onTunnel(sign(claims(), { key: KEY_B })))).toBe(false);
        expect(fetches).toHaveLength(1);
        yield* TestClock.adjust("31 seconds");
        expect(yield* access.admits(onTunnel(sign(claims(), { key: KEY_B })))).toBe(true);
        expect(yield* access.admits(onTunnel(sign(claims())))).toBe(true);
        expect(fetches).toEqual([
          `https://${TEAM}/cdn-cgi/access/certs`,
          `https://${TEAM}/cdn-cgi/access/certs`,
        ]);
      }),
    );
  });

  it.effect("refuses when the key set cannot be read", () =>
    run({ status: 500 }, (access) =>
      Effect.gen(function* () {
        expect(yield* access.admits(onTunnel(sign(claims())))).toBe(false);
      }),
    ),
  );

  it.effect("refuses the tunnel without fetching when turned on with no team or audience", () =>
    run({ access: { teamDomain: "", audience: "" } }, (access, fetches) =>
      Effect.gen(function* () {
        expect(yield* access.admits(onTunnel(sign(claims())))).toBe(false);
        expect(fetches).toEqual([]);
      }),
    ),
  );

  it.effect("admits everything and fetches nothing while off or without a tunnel address", () =>
    Effect.gen(function* () {
      for (const input of [{ access: { enabled: false } }, { publicBaseUrl: "" }]) {
        yield* run(input, (access, fetches) =>
          Effect.gen(function* () {
            expect(yield* access.admits(onTunnel(undefined))).toBe(true);
            expect(fetches).toEqual([]);
          }),
        );
      }
    }),
  );
});

describe("Cloudflare Access middleware", () => {
  it("answers 403 before the route runs when the request is not admitted", async () => {
    let routed = 0;
    const layerRoute = Layer.effectDiscard(
      Effect.gen(function* () {
        const router = yield* HttpRouter.HttpRouter;
        yield* router.add(
          "GET",
          "/api/environment",
          Effect.sync(() => {
            routed += 1;
            return HttpServerResponse.empty();
          }),
        );
      }),
    );
    // Global middleware reads its services from the server's context, as in server.ts.
    const layerApp = Layer.merge(layerRoute, CloudflareAccess.layerHttpMiddleware).pipe(
      Layer.provideMerge(
        Layer.mock(CloudflareAccess.CloudflareAccess)({
          admits: (request) => Effect.succeed(request.assertion === "ok"),
        }),
      ),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(layerApp, { disableLogger: true });
    try {
      const refused = await handler(new Request("https://t3.example.com/api/environment"));
      expect(refused.status).toBe(403);
      expect(routed).toBe(0);
      const admitted = await handler(
        new Request("https://t3.example.com/api/environment", {
          headers: { "cf-access-jwt-assertion": "ok" },
        }),
      );
      expect(admitted.status).toBe(204);
      expect(routed).toBe(1);
    } finally {
      await dispose();
    }
  });

  it.live(
    "enforces Access JWT when Cloudflare tunnel headers are present even if Host does not match publicBaseUrl",
    () =>
      Effect.gen(function* () {
        let routed = 0;
        const fetches: Array<string> = [];
        const http = HttpClient.make((request) =>
          Effect.sync(() => {
            fetches.push(request.url);
            return HttpClientResponse.fromWeb(request, Response.json({ keys: [KEY_A.jwk] }));
          }),
        );
        const layerRoute = Layer.effectDiscard(
          Effect.gen(function* () {
            const router = yield* HttpRouter.HttpRouter;
            yield* router.add(
              "GET",
              "/api/environment",
              Effect.sync(() => {
                routed += 1;
                return HttpServerResponse.empty();
              }),
            );
            yield* router.add(
              "POST",
              "/api/hooks/abc/token",
              Effect.sync(() => {
                routed += 1;
                return HttpServerResponse.empty();
              }),
            );
          }),
        );
        const makeApp = (publicBaseUrl: string) =>
          HttpRouter.toWebHandler(
            Layer.merge(layerRoute, CloudflareAccess.layerHttpMiddleware).pipe(
              Layer.provideMerge(
                CloudflareAccess.layer.pipe(
                  Layer.provide(
                    ServerSettings.layerTest({
                      publicBaseUrl,
                      cmdeck: {
                        cloudflareAccess: { enabled: true, teamDomain: TEAM, audience: AUD },
                      },
                    }),
                  ),
                  Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
                  Layer.provide(PlatformNodeCrypto.layerSignature),
                ),
              ),
            ),
            { disableLogger: true },
          );

        const appWithUrl = makeApp(`https://${TUNNEL}`);
        try {
          // cloudflared rewriting Host to localhost or an alias hostname must still fail closed.
          for (const [url, headers] of [
            ["http://localhost:3783/api/environment", { "cf-ray": "8f1b-LAX" }],
            ["http://alias.example.com/api/environment", { "cf-connecting-ip": "203.0.113.9" }],
            ["http://localhost:3783/api/environment", { "cf-visitor": '{"scheme":"https"}' }],
            ["http://localhost:3783/api/environment", { "cf-ipcountry": "US" }],
            ["http://localhost:3783/api/hooks/%2e%2e/environment", { "cf-ray": "8f1b-LAX" }],
            ["http://localhost:3783/api/hooks/../environment", { "cf-ray": "8f1b-LAX" }],
          ] as const) {
            const refused = yield* Effect.promise(() =>
              appWithUrl.handler(new Request(url, { headers })),
            );
            expect(refused.status).toBe(403);
          }
          expect(routed).toBe(0);

          // Valid JWT on a cf-ray request with rewritten Host is admitted.
          const realNow = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          const admitted = yield* Effect.promise(() =>
            appWithUrl.handler(
              new Request("http://localhost:3783/api/environment", {
                headers: {
                  "cf-ray": "8f1b-LAX",
                  "cf-access-jwt-assertion": sign(
                    claims({ iat: realNow - 60, nbf: realNow - 60, exp: realNow + 3600 }),
                  ),
                },
              }),
            ),
          );
          expect(admitted.status).toBe(204);
          expect(routed).toBe(1);

          // Direct local requests without Cloudflare headers stay admitted with no extra JWKS fetches.
          const fetchesBeforeLocal = fetches.length;
          const local = yield* Effect.promise(() =>
            appWithUrl.handler(new Request("http://127.0.0.1:3783/api/environment")),
          );
          expect(local.status).toBe(204);
          expect(fetches.length).toBe(fetchesBeforeLocal);

          // Webhooks remain exempt even when arriving via Cloudflare Tunnel.
          const webhook = yield* Effect.promise(() =>
            appWithUrl.handler(
              new Request("http://localhost:3783/api/hooks/abc/token", {
                method: "POST",
                headers: { "cf-ray": "8f1b-LAX" },
              }),
            ),
          );
          expect(webhook.status).toBe(204);
        } finally {
          yield* Effect.promise(() => appWithUrl.dispose());
        }

        // Even with publicBaseUrl unset, cf-ray/cf-connecting-ip/cf-visitor must enforce Access.
        const appNoUrl = makeApp("");
        try {
          const refusedNoUrl = yield* Effect.promise(() =>
            appNoUrl.handler(
              new Request("http://localhost:3783/api/environment", {
                headers: { "cf-ray": "8f1b-LAX" },
              }),
            ),
          );
          expect(refusedNoUrl.status).toBe(403);
        } finally {
          yield* Effect.promise(() => appNoUrl.dispose());
        }
      }),
  );
});
