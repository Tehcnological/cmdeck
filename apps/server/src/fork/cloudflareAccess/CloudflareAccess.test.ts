// oxlint-disable effecttsgo/node-builtin-import -- Signs test tokens with real RSA keys.
import * as NodeCrypto from "node:crypto";

import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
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
});
