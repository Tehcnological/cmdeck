import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { resolveTailscaleAdvertisedEndpoints } from "./tailscaleEndpointProvider.ts";

const layerUnusedTailscaleExternalServices = Layer.mergeAll(
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("unexpected Tailscale HTTPS probe")),
  ),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("unexpected tailscale status process")),
  ),
);

const protonAndTailscaleInterfaces = {
  pvpnksintrf1: [{ address: "100.85.0.1", family: "IPv4", internal: false }],
  tailscale0: [{ address: "100.74.126.34", family: "IPv4", internal: false }],
};

describe("tailscale endpoint provider", () => {
  it.effect("does not advertise Proton's CGNAT address as a Tailscale pairing endpoint", () =>
    Effect.gen(function* () {
      const endpoints = yield* resolveTailscaleAdvertisedEndpoints({
        port: 3773,
        networkInterfaces: protonAndTailscaleInterfaces,
        statusJson: `{"Self":{"TailscaleIPs":["100.74.126.34"]}}`,
      });
      assert.deepEqual(
        endpoints.map((endpoint) => endpoint.httpBaseUrl),
        ["http://100.74.126.34:3773/"],
      );
    }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );

  it.effect(
    "recognizes a macOS Tailscale tunnel by its IPv6 address when status is unavailable",
    () =>
      Effect.gen(function* () {
        const endpoints = yield* resolveTailscaleAdvertisedEndpoints({
          port: 3773,
          networkInterfaces: {
            utun3: [{ address: "100.85.0.1", family: "IPv4", internal: false }],
            utun4: [
              { address: "100.74.126.34", family: "IPv4", internal: false },
              { address: "fd7a:115c:a1e0::1234", family: "IPv6", internal: false },
            ],
          },
          statusJson: null,
        });
        assert.deepEqual(
          endpoints.map((endpoint) => endpoint.httpBaseUrl),
          ["http://100.74.126.34:3773/"],
        );
      }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );

  it.effect("offers Tailscale HTTPS only when Serve reaches this desktop's backend", () =>
    Effect.gen(function* () {
      const magicDnsStatus = (servedEnvironmentId: string) =>
        resolveTailscaleAdvertisedEndpoints({
          port: 3773,
          serveEnabled: true,
          networkInterfaces: {},
          statusJson: `{"Self":{"DNSName":"desktop.example.ts.net.","TailscaleIPs":[]}}`,
        }).pipe(
          Effect.map((endpoints) => endpoints.map((endpoint) => endpoint.status)),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json({
                    environmentId:
                      new URL(request.url).hostname === "127.0.0.1"
                        ? "desktop-backend"
                        : servedEnvironmentId,
                    label: "T3 server",
                    platform: { os: "linux", arch: "x64" },
                    serverVersion: "0.1.9",
                    capabilities: { repositoryIdentity: true },
                  }),
                ),
              ),
            ),
          ),
        );

      assert.deepEqual(yield* magicDnsStatus("desktop-backend"), ["available"]);
      assert.deepEqual(yield* magicDnsStatus("another-server"), ["unavailable"]);
    }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );

  describe("says why Tailscale HTTPS is not answering on a Windows host", () => {
    const encoder = new TextEncoder();
    // Shapes captured from tailscale.exe 1.104 on Windows 11, names replaced.
    const statusJson = (capMap: Record<string, unknown>) =>
      JSON.stringify({
        BackendState: "Running",
        Self: {
          DNSName: "desktop.example.ts.net.",
          TailscaleIPs: ["100.67.200.33", "fd7a:115c:a1e0::1"],
          CapMap: capMap,
        },
        CertDomains: ["desktop.example.ts.net"],
      });
    const serveStatusHeldByAnotherApp = JSON.stringify({
      TCP: { "443": { HTTPS: true } },
      Web: {
        "desktop.example.ts.net:443": { Handlers: { "/": { Proxy: "http://192.168.1.50:8080" } } },
      },
    });

    const issueFor = (outputs: { readonly status: string; readonly serveStatus: string }) => {
      const commands: Array<string> = [];
      return resolveTailscaleAdvertisedEndpoints({
        port: 3783,
        serveEnabled: true,
        networkInterfaces: {},
        probe: () => Effect.succeed("unreachable"),
      }).pipe(
        Effect.map((endpoints) => ({
          issue: endpoints.find((endpoint) => endpoint.label === "Tailscale HTTPS")?.issue,
          commands,
        })),
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "win32"),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.die("probe is stubbed")),
            ),
            Layer.succeed(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) => {
                const { command: executable, args } = command as unknown as {
                  readonly command: string;
                  readonly args: ReadonlyArray<string>;
                };
                commands.push([executable, ...args].join(" "));
                const stdout = args[0] === "serve" ? outputs.serveStatus : outputs.status;
                return Effect.succeed(
                  ChildProcessSpawner.makeHandle({
                    pid: ChildProcessSpawner.ProcessId(1),
                    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
                    exitStatus: Effect.succeed({
                      _tag: "Exited",
                      code: ChildProcessSpawner.ExitCode(0),
                    }),
                    isRunning: Effect.succeed(false),
                    kill: () => Effect.void,
                    unref: Effect.succeed(Effect.void),
                    stdin: Sink.drain,
                    stdout: Stream.make(
                      encoder.encode(`${stdout}
`),
                    ),
                    stderr: Stream.empty,
                    all: Stream.empty,
                    getInputFd: () => Sink.drain,
                    getOutputFd: () => Stream.empty,
                  }),
                );
              }),
            ),
          ),
        ),
      );
    };

    it.effect("names HTTPS certificates when the tailnet has not enabled them", () =>
      Effect.gen(function* () {
        const { issue, commands } = yield* issueFor({
          status: statusJson({ "drive:access": null }),
          serveStatus: "null",
        });
        assert.strictEqual(issue, "tailscale-https-disabled");
        assert.deepEqual(commands, ["tailscale.exe status --json"]);
      }),
    );

    it.effect("names the port when another app holds its Serve route", () =>
      Effect.gen(function* () {
        const { issue } = yield* issueFor({
          status: statusJson({ https: null }),
          serveStatus: serveStatusHeldByAnotherApp,
        });
        assert.strictEqual(issue, "tailscale-serve-port-in-use");
      }),
    );

    it.effect("says Serve is not answering yet when nothing else explains it", () =>
      Effect.gen(function* () {
        const { issue, commands } = yield* issueFor({
          status: statusJson({ https: null }),
          serveStatus: "null",
        });
        assert.strictEqual(issue, "tailscale-serve-not-answering");
        assert.deepEqual(commands, [
          "tailscale.exe status --json",
          "tailscale.exe serve status --json",
        ]);
      }),
    );
  });

  it.effect("omits the HTTP Tailscale IP only while Serve answers HTTPS on the backend port", () =>
    Effect.gen(function* () {
      const availableUrls = (
        servePort: number,
        probeResult: "matched" | "other-https" | "unreachable",
      ) =>
        resolveTailscaleAdvertisedEndpoints({
          port: 3773,
          serveEnabled: true,
          servePort,
          networkInterfaces: protonAndTailscaleInterfaces,
          statusJson: `{"Self":{"DNSName":"desktop.example.ts.net.","TailscaleIPs":["100.74.126.34"]}}`,
          probe: () => Effect.succeed(probeResult),
        }).pipe(
          Effect.map((endpoints) =>
            endpoints
              .filter((endpoint) => endpoint.status === "available")
              .map((endpoint) => endpoint.httpBaseUrl),
          ),
        );
      const ipUrl = "http://100.74.126.34:3773/";

      assert.deepEqual(yield* availableUrls(3773, "matched"), [
        "https://desktop.example.ts.net:3773/",
      ]);
      assert.deepEqual(yield* availableUrls(3773, "other-https"), []);
      assert.deepEqual(yield* availableUrls(3773, "unreachable"), [ipUrl]);
      assert.deepEqual(yield* availableUrls(443, "matched"), [
        ipUrl,
        "https://desktop.example.ts.net/",
      ]);
    }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );
});
