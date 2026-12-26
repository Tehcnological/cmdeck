import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  isAccessGateAnswer,
  mayBeBehindAccessGate,
  orAccessLoginRequired,
  type GateProbeAnswer,
} from "./accessGate.ts";
import { ConnectionBlockedError, ConnectionTransientError } from "./model.ts";

const DESCRIPTOR = "https://t3.example.com/.well-known/t3/environment";

describe("mayBeBehindAccessGate", () => {
  it.each([
    ["https://t3.example.com", true],
    ["https://t3.example.com:8443/", true],
    ["http://t3.example.com", false],
    ["http://127.0.0.1:3783", false],
    ["https://127.0.0.1:3783", false],
    ["http://localhost:3783", false],
    ["https://192.168.1.20:3784", false],
    ["https://[::1]:3783", false],
    ["https://desktop.tail1234.ts.net", false],
    ["https://desktop", false],
    ["https://nas.local", false],
    ["https://box.lan", false],
    ["https://host.home.arpa", false],
    ["not a url", false],
  ])("%s -> %s", (url, expected) => {
    expect(mayBeBehindAccessGate(url)).toBe(expected);
  });
});

describe("isAccessGateAnswer", () => {
  const json = { status: 200, url: DESCRIPTOR, contentType: "application/json" };
  const table: ReadonlyArray<readonly [string, GateProbeAnswer, boolean]> = [
    ["CMDeck's own descriptor", json, false],
    ["a browser's opaque redirect", { status: 0, url: DESCRIPTOR, contentType: null }, true],
    ["a 302 a client did not follow", { status: 302, url: DESCRIPTOR, contentType: null }, true],
    ["Access's 401 to AJAX", { status: 401, url: DESCRIPTOR, contentType: "text/html" }, true],
    [
      "a followed redirect to the login page",
      {
        status: 200,
        url: "https://myteam.cloudflareaccess.com/cdn-cgi/access/login/t3.example.com",
        contentType: "text/html",
      },
      true,
    ],
    ["an HTML page instead of JSON", { ...json, contentType: "text/html; charset=utf-8" }, true],
    ["the tunnel is down (530)", { status: 530, url: DESCRIPTOR, contentType: "text/html" }, false],
    ["CMDeck is down (502)", { status: 502, url: DESCRIPTOR, contentType: "text/html" }, false],
    ["CMDeck refused (403)", { status: 403, url: DESCRIPTOR, contentType: "text/plain" }, false],
    ["no URL", { status: 200, url: "", contentType: "application/json" }, false],
  ];
  it.each(table)("%s -> %s", (_name, answer, expected) => {
    expect(isAccessGateAnswer(answer)).toBe(expected);
  });
});

describe("orAccessLoginRequired", () => {
  const network = new ConnectionTransientError({ reason: "network", detail: "Failed to fetch" });
  const answering = (response: () => Response) => {
    const urls: Array<string> = [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        urls.push(request.url);
        return HttpClientResponse.fromWeb(request, response());
      }),
    );
    return { urls, client };
  };
  const run = (
    httpBaseUrl: string,
    error: ConnectionTransientError | ConnectionBlockedError,
    client: HttpClient.HttpClient,
  ) =>
    orAccessLoginRequired(httpBaseUrl)(error).pipe(
      Effect.flip,
      Effect.provideService(HttpClient.HttpClient, client),
    );

  it.effect("turns a failed reconnect behind an expired Access sign-in into a blocked error", () =>
    Effect.gen(function* () {
      const { urls, client } = answering(() => new Response(null, { status: 401 }));
      const failure = yield* run("https://t3.example.com", network, client);
      expect(failure._tag).toBe("ConnectionBlockedError");
      expect(failure).toMatchObject({ reason: "authentication", failureCause: "access_login" });
      expect(urls).toEqual([DESCRIPTOR]);
    }),
  );

  it.effect("keeps the original error when the descriptor answers as CMDeck", () =>
    Effect.gen(function* () {
      const { client } = answering(() => Response.json({ environmentId: "x" }));
      expect(yield* run("https://t3.example.com", network, client)).toBe(network);
    }),
  );

  it.effect("never probes LAN, Tailscale or loopback routes, or errors that do not retry", () =>
    Effect.gen(function* () {
      const { urls, client } = answering(() => new Response(null, { status: 401 }));
      for (const base of [
        "http://127.0.0.1:3783",
        "https://192.168.1.20:3784",
        "https://desktop.tail1234.ts.net",
      ]) {
        expect(yield* run(base, network, client)).toBe(network);
      }
      const refused = new ConnectionBlockedError({ reason: "authentication", detail: "no" });
      expect(yield* run("https://t3.example.com", refused, client)).toBe(refused);
      const timeout = new ConnectionTransientError({ reason: "timeout", detail: "slow" });
      expect(yield* run("https://t3.example.com", timeout, client)).toBe(timeout);
      expect(urls).toEqual([]);
    }),
  );
});
